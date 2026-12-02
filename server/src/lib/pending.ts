import db from "../db";
import { queueChunkDeletions } from "./deletions";
import { logger } from "./logger";

/**
 * Delete pending (never-finalized) uploads and queue their blobs for removal.
 * `cutoffSeconds` matches `files.created_at`; the default purges everything.
 */
export function purgePendingFiles(
  cutoffSeconds = Number.MAX_SAFE_INTEGER,
): number {
  try {
    const where =
      "file_id IN (SELECT id FROM files WHERE status = 'pending' AND created_at < ?)";
    const chunks = db
      .prepare(`SELECT message_id, channel_id FROM chunks WHERE ${where}`)
      .all(cutoffSeconds) as { message_id: string; channel_id: string }[];

    db.run(`DELETE FROM chunks WHERE ${where}`, [cutoffSeconds]);
    db.run("DELETE FROM files WHERE status = 'pending' AND created_at < ?", [
      cutoffSeconds,
    ]);

    if (chunks.length > 0) {
      queueChunkDeletions(chunks);
      logger.info(`Purged ${chunks.length} shards from stale uploads`);
    }
    return chunks.length;
  } catch (error: unknown) {
    logger.error("Failed to purge pending uploads:", error);
    return 0;
  }
}
