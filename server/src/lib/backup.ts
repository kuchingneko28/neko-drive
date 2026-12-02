import { randomBytes } from "node:crypto";
import { mkdirSync, readdirSync, statSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import db from "../db";
import {
  DB_PATH,
  DISCORD_BACKUP_CHANNEL_ID,
  DISCORD_BOT_TOKEN,
  LOCAL_STORAGE_DIR,
  MAX_BACKUP_BYTES,
  STORAGE,
} from "../config";
import { discordFetch } from "./discord";
import { logger } from "./logger";

let running = false;
let queued = false;

/** Coalesce mutations into one snapshot; never run two backups at once. */
export function backupDatabase(): void {
  // There is nothing to snapshot for an in-memory database (tests).
  if (DB_PATH === ":memory:") return;
  if (STORAGE === "discord" && !DISCORD_BACKUP_CHANNEL_ID) {
    logger.warn("Backup skipped: DISCORD_BACKUP_CHANNEL_ID is not set");
    return;
  }
  if (running) {
    queued = true;
    return;
  }
  running = true;
  run().finally(() => {
    running = false;
    if (queued) {
      queued = false;
      backupDatabase();
    }
  });
}

async function run(): Promise<void> {
  const timestamp = Math.floor(Date.now() / 1000);
  const snapshotPath = join(
    dirname(DB_PATH) || ".",
    `.neko-backup-${timestamp}-${randomBytes(4).toString("hex")}.db`,
  );

  try {
    // A consistent copy while WAL is active. Copying neko.db directly can miss
    // committed transactions that still live in the -wal sidecar.
    db.exec(`VACUUM INTO '${snapshotPath.replace(/'/g, "''")}'`);
    const size = Bun.file(snapshotPath).size;

    if (size > MAX_BACKUP_BYTES) {
      logger.error(
        `Backup skipped: ${size} bytes exceeds the ${MAX_BACKUP_BYTES} byte limit`,
      );
      return;
    }

    if (STORAGE === "local") {
      await saveLocalBackup(snapshotPath, timestamp);
    } else {
      await saveDiscordBackup(snapshotPath, timestamp);
    }
  } catch (error) {
    logger.error(
      "Backup failed:",
      error instanceof Error ? error.message : error,
    );
  } finally {
    try {
      unlinkSync(snapshotPath);
    } catch {
      // Already gone, or never created.
    }
  }
}

async function saveLocalBackup(
  snapshotPath: string,
  timestamp: number,
): Promise<void> {
  const dir = join(LOCAL_STORAGE_DIR, "backups");
  mkdirSync(dir, { recursive: true });
  const dest = join(dir, `neko-${timestamp}.db`);
  await Bun.write(dest, Bun.file(snapshotPath));

  // Keep the three newest snapshots.
  const snapshots = readdirSync(dir)
    .filter((name) => name.startsWith("neko-") && name.endsWith(".db"))
    .map((name) => ({ name, mtime: statSync(join(dir, name)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime);
  for (const old of snapshots.slice(3)) {
    unlinkSync(join(dir, old.name));
  }

  logger.info(`Database snapshot saved to ${dest}`);
}

async function saveDiscordBackup(
  snapshotPath: string,
  timestamp: number,
): Promise<void> {
  const prefix = "📦 **Neko Drive Automated Backup**";

  const list = await discordFetch(
    `https://discord.com/api/v10/channels/${DISCORD_BACKUP_CHANNEL_ID}/messages?limit=10`,
    { headers: { Authorization: `Bot ${DISCORD_BOT_TOKEN}` } },
  );
  if (list.ok) {
    const messages = (await list.json()) as { id: string; content: string }[];
    for (const message of messages) {
      if (message.content.startsWith(prefix)) {
        await discordFetch(
          `https://discord.com/api/v10/channels/${DISCORD_BACKUP_CHANNEL_ID}/messages/${message.id}`,
          {
            method: "DELETE",
            headers: { Authorization: `Bot ${DISCORD_BOT_TOKEN}` },
          },
        ).catch(() => {});
      }
    }
  }

  const formData = new FormData();
  formData.append(
    "files[0]",
    new Blob([await Bun.file(snapshotPath).arrayBuffer()]),
    `neko_backup_${timestamp}.db`,
  );
  formData.append("content", `${prefix}\nTime: <t:${timestamp}:F>`);

  const response = await discordFetch(
    `https://discord.com/api/v10/channels/${DISCORD_BACKUP_CHANNEL_ID}/messages`,
    {
      method: "POST",
      headers: { Authorization: `Bot ${DISCORD_BOT_TOKEN}` },
      body: formData,
    },
  );

  if (!response.ok) {
    throw new Error(`Backup upload failed: ${response.status}`);
  }
  logger.info("Database backed up to Discord");
}
