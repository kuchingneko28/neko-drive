import { Hono } from "hono";
import db from "../db";
import { backupDatabase } from "../lib/backup";
import { queueChunkDeletions, queueDeletions } from "../lib/deletions";
import { purgePendingFiles } from "../lib/pending";
import { putBlob } from "../lib/storage";
import { logger } from "../lib/logger";
import { apiResponse } from "../lib/response";
import { MAX_FILE_BYTES } from "../config";

interface FileInitRequest {
  id: string;
  name: string;
  size: number;
  type?: string;
  iv?: string | null;
  salt?: string | null;
  kdfIterations?: number;
}

const upload = new Hono();
const HEX_REGEX = /^[0-9a-fA-F]+$/;
const MAX_CHUNK_SIZE = 10 * 1024 * 1024;
const LEGACY_KDF_ITERATIONS = 100_000;
const MAX_KDF_ITERATIONS = 2_000_000;

function isValidHex(value: string, minLength = 1): boolean {
  return value.length >= minLength && HEX_REGEX.test(value);
}

upload.post("/file/init", async (ctx) => {
  const body = (await ctx.req.json()) as FileInitRequest;
  const { id, name, size, type } = body;
  const iv = body.iv || null;
  const salt = body.salt || null;
  const kdfIterations = body.kdfIterations ?? LEGACY_KDF_ITERATIONS;

  if (!id || typeof id !== "string" || id.length > 64) {
    return apiResponse.error(ctx, "Invalid or missing file id", 400);
  }
  if (!name || typeof name !== "string" || name.length > 512) {
    return apiResponse.error(ctx, "Invalid or missing file name", 400);
  }
  if (typeof size !== "number" || size <= 0) {
    return apiResponse.error(ctx, "Invalid file size", 400);
  }
  if (MAX_FILE_BYTES > 0 && size > MAX_FILE_BYTES) {
    return apiResponse.error(
      ctx,
      `File is too large (max ${MAX_FILE_BYTES} bytes)`,
      413,
    );
  }
  if (iv && (!isValidHex(iv, 32) || iv.length !== 32)) {
    return apiResponse.error(ctx, "IV must be exactly 16 bytes", 400);
  }
  if (salt && (!isValidHex(salt, 32) || salt.length > 128)) {
    return apiResponse.error(ctx, "Invalid salt format", 400);
  }
  if (Boolean(iv) !== Boolean(salt)) {
    return apiResponse.error(ctx, "IV and salt must be provided together", 400);
  }
  if (
    !Number.isInteger(kdfIterations) ||
    kdfIterations < LEGACY_KDF_ITERATIONS ||
    kdfIterations > MAX_KDF_ITERATIONS
  ) {
    return apiResponse.error(ctx, "Invalid KDF iteration count", 400);
  }

  try {
    const existing = db
      .prepare(
        "SELECT status, name, size, iv, salt, kdf_iterations FROM files WHERE id = ?",
      )
      .get(id) as
      | {
          status: string;
          name: string;
          size: number;
          iv: string | null;
          salt: string | null;
          kdf_iterations: number | null;
        }
      | undefined;

    if (existing) {
      if (existing.status === "active") {
        return apiResponse.error(
          ctx,
          "File ID already exists and is active",
          409,
        );
      }

      // Idempotent init: resuming the same pending upload must keep its
      // chunks (and its IV/salt) instead of deleting them.
      const sameUpload =
        existing.status === "pending" &&
        existing.name === name &&
        existing.size === size &&
        existing.iv === iv &&
        existing.salt === salt &&
        (existing.kdf_iterations ?? LEGACY_KDF_ITERATIONS) === kdfIterations;
      if (sameUpload) return apiResponse.success(ctx);

      const oldChunks = db
        .prepare("SELECT message_id, channel_id FROM chunks WHERE file_id = ?")
        .all(id) as { message_id: string; channel_id: string }[];
      db.run("DELETE FROM files WHERE id = ?", [id]);
      queueChunkDeletions(oldChunks);
    }

    db.run(
      `INSERT INTO files
         (id, name, size, type, iv, salt, kdf_iterations, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        name,
        size,
        type || "application/octet-stream",
        iv,
        salt,
        kdfIterations,
        "pending",
      ],
    );
    return apiResponse.success(ctx);
  } catch (error: unknown) {
    logger.error("Init error:", error);
    return apiResponse.error(ctx, "Failed to initialize file record", 500);
  }
});

upload.post("/file/:id/chunk", async (ctx) => {
  const fileId = ctx.req.param("id");

  let chunkIndex = 0;
  const chunkHeader = ctx.req.header("X-Chunk-Number");
  const contentRange = ctx.req.header("Content-Range");

  if (chunkHeader) {
    chunkIndex = parseInt(chunkHeader, 10);
    if (isNaN(chunkIndex) || chunkIndex < 1) {
      return apiResponse.error(ctx, "Invalid X-Chunk-Number header", 400);
    }
    chunkIndex -= 1;
  } else if (contentRange) {
    const match = contentRange.match(/bytes (\d+)-(\d+)\/(\d+)/);
    if (!match) {
      return apiResponse.error(ctx, "Invalid Content-Range header", 400);
    }
    const start = parseInt(match[1], 10);
    if (start > 0) {
      const first = db
        .prepare("SELECT size FROM chunks WHERE file_id = ? AND idx = 0")
        .get(fileId) as { size: number } | undefined;
      if (!first) {
        return apiResponse.error(
          ctx,
          "Missing initial chunk; cannot compute index",
          400,
        );
      }
      chunkIndex = Math.round(start / first.size);
    }
  }

  const buffer = await ctx.req.arrayBuffer();

  if (!buffer || buffer.byteLength === 0) {
    return apiResponse.error(ctx, "Empty chunk", 400);
  }
  if (buffer.byteLength > MAX_CHUNK_SIZE) {
    return apiResponse.error(
      ctx,
      `Chunk too large (max ${MAX_CHUNK_SIZE} bytes)`,
      413,
    );
  }

  const file = db
    .prepare("SELECT 1 FROM files WHERE id = ? AND status = 'pending'")
    .get(fileId);
  if (!file) {
    return apiResponse.error(ctx, "Upload session invalid or aborted", 404);
  }

  try {
    const existing = db
      .prepare(
        "SELECT message_id, channel_id FROM chunks WHERE file_id = ? AND idx = ?",
      )
      .get(fileId, chunkIndex) as
      { message_id: string; channel_id: string } | undefined;

    if (existing) {
      db.run("DELETE FROM chunks WHERE file_id = ? AND idx = ?", [
        fileId,
        chunkIndex,
      ]);
      queueDeletions([existing.message_id], existing.channel_id);
    }

    const stored = await putBlob(
      buffer,
      `chunk_${fileId}_${chunkIndex}.bin`,
      ctx.req.raw.signal,
    );

    const stillPending = db
      .prepare("SELECT 1 FROM files WHERE id = ? AND status = 'pending'")
      .get(fileId);
    if (!stillPending) {
      queueDeletions([stored.id], stored.channelId);
      return apiResponse.error(ctx, "Upload aborted during transfer", 404);
    }

    db.run(
      "INSERT INTO chunks (file_id, idx, message_id, channel_id, size, url) VALUES (?, ?, ?, ?, ?, ?)",
      [
        fileId,
        chunkIndex,
        stored.id,
        stored.channelId,
        buffer.byteLength,
        stored.url,
      ],
    );

    return apiResponse.success(ctx, { messageId: stored.id });
  } catch (error: unknown) {
    logger.error(`Chunk ${chunkIndex} error:`, error);
    return apiResponse.error(ctx, "Failed to store chunk", 500);
  }
});

upload.get("/file/:id/chunks", async (ctx) => {
  const fileId = ctx.req.param("id");
  try {
    const chunks = db
      .prepare("SELECT idx FROM chunks WHERE file_id = ? ORDER BY idx")
      .all(fileId) as { idx: number }[];
    return apiResponse.success(
      ctx,
      chunks.map((chunk) => chunk.idx),
    );
  } catch (error: unknown) {
    logger.error("Chunk discovery error:", error);
    return apiResponse.error(ctx, "Failed to fetch chunk metadata", 500);
  }
});

upload.post("/file/:id/finalize", async (ctx) => {
  const fileId = ctx.req.param("id");

  try {
    const file = db
      .prepare("SELECT size, status, iv FROM files WHERE id = ?")
      .get(fileId) as
      { size: number; status: string; iv: string | null } | undefined;
    if (!file) return apiResponse.error(ctx, "File not found", 404);
    if (file.status === "active") return apiResponse.success(ctx);
    if (file.status !== "pending") {
      return apiResponse.error(ctx, "Upload is not pending", 409);
    }

    const chunks = db
      .prepare("SELECT idx, size FROM chunks WHERE file_id = ? ORDER BY idx")
      .all(fileId) as { idx: number; size: number }[];

    if (chunks.length === 0) {
      return apiResponse.error(ctx, "Upload has no chunks", 409);
    }
    for (let i = 0; i < chunks.length; i++) {
      if (chunks[i].idx !== i) {
        return apiResponse.error(ctx, "Upload has missing chunks", 409);
      }
    }
    const storedBytes = chunks.reduce((sum, chunk) => sum + chunk.size, 0);
    // Encrypted chunks carry a 16-byte GCM tag; unencrypted chunks must match
    // the declared size exactly.
    const sizeMatches = file.iv
      ? storedBytes >= file.size
      : storedBytes === file.size;
    if (!sizeMatches) {
      return apiResponse.error(ctx, "Upload is incomplete", 409);
    }

    db.run("UPDATE files SET status = 'active' WHERE id = ?", [fileId]);
    logger.info(`Finalized ${fileId} (${chunks.length} chunks)`);

    if (ctx.req.query("skip_backup") !== "true") backupDatabase();
    return apiResponse.success(ctx);
  } catch (error: unknown) {
    logger.error("Finalize error:", error);
    return apiResponse.error(ctx, "Failed to finalize file", 500);
  }
});

upload.post("/file/:id/abort", async (ctx) => {
  const fileId = ctx.req.param("id");

  try {
    const chunks = db
      .prepare("SELECT message_id, channel_id FROM chunks WHERE file_id = ?")
      .all(fileId) as { message_id: string; channel_id: string }[];

    // The FK cascade removes the chunk rows.
    db.run("DELETE FROM files WHERE id = ? AND status = 'pending'", [fileId]);
    queueChunkDeletions(chunks);

    return apiResponse.success(ctx);
  } catch (error: unknown) {
    logger.error(`Failed to abort ${fileId}:`, error);
    return apiResponse.error(ctx, "Failed to abort upload", 500);
  }
});

upload.delete("/file/pending/all", async (ctx) => {
  const purgedCount = purgePendingFiles();
  return apiResponse.success(ctx, { purgedCount });
});

export default upload;
