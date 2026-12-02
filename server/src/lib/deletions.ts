import db from "../db";
import { logger } from "./logger";
import { deleteBlob } from "./storage";

/**
 * Durable delete queue. DB rows are removed immediately; the actual blob
 * deletion happens here, retried until it succeeds. A crash or a Discord
 * outage no longer leaks chunks forever.
 */
let flushing = false;

export function queueDeletions(
  ids: Array<string | null | undefined>,
  channelId?: string | null,
): void {
  const rows = ids.filter((id): id is string => Boolean(id));
  if (rows.length === 0) return;

  const insert = db.prepare(
    "INSERT OR IGNORE INTO deletions (message_id, channel_id) VALUES (?, ?)",
  );
  const enqueue = db.transaction(() => {
    for (const id of rows) insert.run(id, channelId ?? null);
  });
  enqueue();

  void flushDeletions();
}

/** Group chunk rows by channel so one flush handles each channel's batch. */
export function queueChunkDeletions(
  chunks: Array<{ message_id: string; channel_id?: string | null }>,
): void {
  const byChannel = new Map<string, string[]>();
  for (const chunk of chunks) {
    const channel = chunk.channel_id ?? "";
    const ids = byChannel.get(channel) ?? [];
    ids.push(chunk.message_id);
    byChannel.set(channel, ids);
  }

  for (const [channel, ids] of byChannel) {
    queueDeletions(ids, channel || undefined);
  }
}

export async function flushDeletions(limit = 100): Promise<void> {
  if (flushing) return;
  flushing = true;

  try {
    const rows = db
      .prepare(
        `SELECT message_id, channel_id FROM deletions
         ORDER BY created_at ASC LIMIT ?`,
      )
      .all(limit) as { message_id: string; channel_id: string | null }[];

    for (const row of rows) {
      try {
        await deleteBlob(row.message_id, row.channel_id);
        db.run("DELETE FROM deletions WHERE message_id = ?", [row.message_id]);
      } catch (error) {
        db.run(
          "UPDATE deletions SET attempts = attempts + 1 WHERE message_id = ?",
          [row.message_id],
        );
        logger.warn(
          `Blob delete failed, will retry: ${row.message_id}`,
          error instanceof Error ? error.message : error,
        );
        // Stop this batch — likely rate limited or offline.
        break;
      }
    }
  } finally {
    flushing = false;
  }
}
