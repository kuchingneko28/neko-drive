import { Hono } from "hono";
import db from "../db";
import { backupDatabase } from "../lib/backup";
import { logger } from "../lib/logger";
import { apiResponse } from "../lib/response";
import { storageHealth } from "../lib/storage";
import { DEBUG, STORAGE, VERSION } from "../config";
import type { SystemStats } from "../types";

const system = new Hono();

let lastCheck = 0;
let cachedStorageStatus = "unknown";
const CACHE_TTL = 30_000;

system.get("/health", async (ctx) => {
  const stats: SystemStats = {
    uptime: process.uptime(),
    memory: process.memoryUsage(),
    database: "offline",
    discord: "checking",
    version: VERSION,
    debug: DEBUG,
  };

  try {
    const result = db.prepare("SELECT 1 as ok").get() as
      { ok: number } | undefined;
    if (result?.ok === 1) stats.database = "online";
  } catch (error) {
    logger.error("Database health check failed:", error);
    stats.database = "error";
  }

  const now = Date.now();
  if (now - lastCheck > CACHE_TTL || cachedStorageStatus === "unknown") {
    cachedStorageStatus = await storageHealth();
    lastCheck = now;
  }

  stats.discord = cachedStorageStatus;
  return apiResponse.success(ctx, { ...stats, storage: STORAGE });
});

system.get("/stats", async (ctx) => {
  try {
    const storage = db
      .prepare(
        `SELECT COUNT(*) as totalFiles, COALESCE(SUM(size), 0) as totalSize
         FROM files WHERE status = 'active'`,
      )
      .get() as { totalFiles: number; totalSize: number };

    const encrypted = db
      .prepare(
        `SELECT COUNT(*) as count FROM files
         WHERE status = 'active' AND iv IS NOT NULL AND iv != ''`,
      )
      .get() as { count: number };

    const chunks = db
      .prepare(
        `SELECT COUNT(*) as count FROM chunks
         WHERE file_id IN (SELECT id FROM files WHERE status = 'active')`,
      )
      .get() as { count: number };

    const trashed = db
      .prepare("SELECT COUNT(*) as count FROM files WHERE status = 'trashed'")
      .get() as { count: number };

    let dbSize = 0;
    try {
      const pageCount = db.prepare("PRAGMA page_count").get() as {
        page_count: number;
      };
      const pageSize = db.prepare("PRAGMA page_size").get() as {
        page_size: number;
      };
      dbSize = pageCount.page_count * pageSize.page_size;
    } catch {
      dbSize = 0;
    }

    return apiResponse.success(ctx, {
      storage,
      encryptedFiles: encrypted.count,
      standardFiles: storage.totalFiles - encrypted.count,
      totalChunks: chunks.count,
      avgFileSize:
        storage.totalFiles > 0
          ? Math.round(storage.totalSize / storage.totalFiles)
          : 0,
      trashedFiles: trashed.count,
      dbSize,
      backend: STORAGE,
    });
  } catch (error: unknown) {
    logger.error("Stats error:", error);
    return apiResponse.error(ctx, "Failed to fetch storage stats", 500);
  }
});

system.post("/backup", async (ctx) => {
  try {
    logger.info("Manual backup triggered");
    backupDatabase();
    return apiResponse.success(ctx, { message: "Backup started" });
  } catch (error) {
    logger.error("Manual backup error:", error);
    return apiResponse.error(ctx, "Failed to start backup", 500);
  }
});

export default system;
