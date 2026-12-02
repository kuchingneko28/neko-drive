import { Hono } from "hono";
import db from "../db";
import { logger } from "../lib/logger";
import { apiResponse } from "../lib/response";
import { openBlob } from "../lib/storage";
import type { ChunkMetadata, FileMetadata } from "../types";

const download = new Hono();

const MAX_ATTEMPTS = 2;

async function fetchChunk(
  chunk: ChunkMetadata,
  signal: AbortSignal,
): Promise<Response> {
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    if (signal.aborted) throw new Error("Client aborted");
    const response = await openBlob(chunk, undefined, signal);
    if (response) return response;
    if (attempt < MAX_ATTEMPTS) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
  throw new Error(`Chunk ${chunk.idx} is unavailable`);
}

download.get("/:id", async (ctx) => {
  const fileId = ctx.req.param("id");

  try {
    const file = db
      .prepare(
        "SELECT id, name, size, type FROM files WHERE id = ? AND status != 'pending'",
      )
      .get(fileId) as FileMetadata | undefined;
    if (!file) return apiResponse.error(ctx, "File not found", 404);

    const chunks = db
      .prepare(
        "SELECT idx, size, url, message_id, channel_id FROM chunks WHERE file_id = ? ORDER BY idx ASC",
      )
      .all(fileId) as ChunkMetadata[];

    if (chunks.length === 0) {
      return apiResponse.error(ctx, "File has no chunks", 404);
    }

    const single = ctx.req.query("index");
    if (single !== undefined) {
      const idx = parseInt(single, 10);
      const chunk = chunks.find((item) => item.idx === idx);
      if (!chunk) return apiResponse.error(ctx, "Chunk not found", 404);

      const response = await fetchChunk(chunk, ctx.req.raw.signal);
      return new Response(response.body, {
        headers: {
          "Content-Length": chunk.size.toString(),
          "Content-Type": "application/octet-stream",
          "Cache-Control": "no-cache",
        },
      });
    }

    const parsedStartChunk = parseInt(ctx.req.query("start_chunk") || "0", 10);
    const startChunkIndex = Number.isFinite(parsedStartChunk)
      ? parsedStartChunk
      : 0;
    const remaining = chunks.filter((chunk) => chunk.idx >= startChunkIndex);
    const totalEncryptedSize = remaining.reduce(
      (sum, chunk) => sum + chunk.size,
      0,
    );

    const { readable, writable } = new TransformStream<Uint8Array>();
    const writer = writable.getWriter();

    void (async () => {
      const WINDOW_SIZE = 3;
      const pending: Array<Promise<Response> | null> = new Array(
        remaining.length,
      ).fill(null);

      // Prefetches may never be awaited after an earlier chunk fails; attach a
      // no-op catch so they cannot surface as unhandled rejections.
      const startFetch = (chunk: ChunkMetadata) => {
        const promise = fetchChunk(chunk, ctx.req.raw.signal);
        promise.catch(() => {});
        return promise;
      };

      try {
        for (let i = 0; i < Math.min(WINDOW_SIZE, remaining.length); i++) {
          pending[i] = startFetch(remaining[i]);
        }

        for (let i = 0; i < remaining.length; i++) {
          if (ctx.req.raw.signal.aborted) throw new Error("Client aborted");

          const response = await pending[i];
          if (!response?.body) {
            throw new Error(`Chunk ${remaining[i].idx} has no body`);
          }
          pending[i] = null;

          const next = i + WINDOW_SIZE;
          if (next < remaining.length) {
            pending[next] = startFetch(remaining[next]);
          }

          const reader = response.body.getReader();
          while (true) {
            if (ctx.req.raw.signal.aborted) throw new Error("Client aborted");
            const { done, value } = await reader.read();
            if (done) break;
            await writer.write(value);
          }
        }

        await writer.close();
      } catch (error) {
        if (ctx.req.raw.signal.aborted) {
          logger.info(`[STREAM ABORT] File ${fileId} cancelled by client`);
        } else {
          logger.error(
            `[STREAM] File ${fileId} failed:`,
            error instanceof Error ? error.message : error,
          );
        }
        writer.abort(error).catch(() => {});
      }
    })();

    const disposition =
      ctx.req.query("inline") === "true" ? "inline" : "attachment";
    const encodedFilename = encodeURIComponent(file.name);

    return new Response(readable, {
      headers: {
        "Content-Length": totalEncryptedSize.toString(),
        "Content-Disposition": `${disposition}; filename*=UTF-8''${encodedFilename}`,
        "Content-Type": file.type || "application/octet-stream",
        "Cache-Control": "no-cache",
      },
    });
  } catch (error) {
    logger.error("Download error:", error);
    return apiResponse.error(ctx, "Internal Server Error", 500);
  }
});

export default download;
