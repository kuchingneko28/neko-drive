import { app } from "./app";
import { logger } from "./lib/logger";
import { IDLE_TIMEOUT, PORT, STALE_PENDING_MS } from "./config";
import { pruneSessions } from "./lib/auth";
import { flushDeletions } from "./lib/deletions";
import { purgePendingFiles } from "./lib/pending";
import { backupDatabase } from "./lib/backup";
import { ensureStorage } from "./lib/storage";
import db from "./db";

ensureStorage();
logger.info(`Neko Drive ${PORT} — storage ready`);

let vacuumTimer: Timer | null = null;
let cleanupTimer: Timer | null = null;
let backupTimer: Timer | null = null;

function scheduleVacuum() {
  vacuumTimer = setTimeout(
    () => {
      try {
        db.exec("VACUUM;");
        logger.info("Scheduled VACUUM complete");
      } catch (error) {
        logger.error("Scheduled VACUUM failed:", error);
      }
      scheduleVacuum();
    },
    4 * 60 * 60 * 1000,
  );
}

function scheduleCleanup() {
  cleanupTimer = setTimeout(
    () => {
      pruneSessions();
      purgePendingFiles(Math.floor((Date.now() - STALE_PENDING_MS) / 1000));
      void flushDeletions();
      scheduleCleanup();
    },
    5 * 60 * 1000,
  );
}

function scheduleBackup() {
  backupTimer = setTimeout(
    () => {
      backupDatabase();
      scheduleBackup();
    },
    24 * 60 * 60 * 1000,
  );
}

scheduleVacuum();
scheduleCleanup();
scheduleBackup();

// Boot sweep: stale uploads and queued deletes should not wait five minutes.
purgePendingFiles(Math.floor((Date.now() - STALE_PENDING_MS) / 1000));
void flushDeletions();

function shutdown(signal: string) {
  logger.info(`Received ${signal}, shutting down...`);
  if (vacuumTimer) clearTimeout(vacuumTimer);
  if (cleanupTimer) clearTimeout(cleanupTimer);
  if (backupTimer) clearTimeout(backupTimer);
  db.close();
  process.exit(0);
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

export default {
  port: PORT,
  hostname: "0.0.0.0",
  fetch: app.fetch,
  idleTimeout: IDLE_TIMEOUT,
};
