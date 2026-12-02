import { Hono } from "hono";
import db from "../db";
import { logger } from "../lib/logger";
import { apiResponse } from "../lib/response";
import { openBlob } from "../lib/storage";
import type { ChunkMetadata, FileMetadata } from "../types";

const stream = new Hono();

interface Segment {
  chunk: ChunkMetadata;
  start: number;
  end: number;
}

stream.get("/file/:id", async (ctx) => {
  const fileId = ctx.req.param("id");
  const rangeHeader = ctx.req.header("Range");

  try {
    const file = db
      .prepare(
        "SELECT size, name, type FROM files WHERE id = ? AND status != 'pending'",
      )
      .get(fileId) as FileMetadata | undefined;
    if (!file) return apiResponse.error(ctx, "File not found", 404);

    let start = 0;
    let end = file.size - 1;

    if (rangeHeader) {
      const parts = rangeHeader.replace(/bytes=/, "").split("-");
      start = parseInt(parts[0], 10);
      if (isNaN(start)) {
        const suffix = parseInt(parts[1], 10);
        if (isNaN(suffix) || suffix <= 0) {
          ctx.header("Content-Range", `bytes */${file.size}`);
          return apiResponse.error(ctx, "Range Not Satisfiable", 416);
        }
        start = Math.max(0, file.size - suffix);
        end = file.size - 1;
      } else {
        if (parts[1]) end = parseInt(parts[1], 10);
        if (isNaN(end)) end = file.size - 1;
        end = Math.min(end, file.size - 1);
      }
    }

    if (start > end || start >= file.size) {
      ctx.header("Content-Range", `bytes */${file.size}`);
      return apiResponse.error(ctx, "Range Not Satisfiable", 416);
    }

    const chunks = db
      .prepare(
        "SELECT idx, size, url, message_id, channel_id FROM chunks WHERE file_id = ? ORDER BY idx ASC",
      )
      .all(fileId) as ChunkMetadata[];

    const segments: Segment[] = [];
    let offset = 0;
    for (const chunk of chunks) {
      const chunkEnd = offset + chunk.size - 1;
      if (chunkEnd < start) {
        offset += chunk.size;
        continue;
      }
      segments.push({
        chunk,
        start: Math.max(start, offset) - offset,
        end: Math.min(end, chunkEnd) - offset,
      });
      if (chunkEnd >= end) break;
      offset += chunk.size;
    }

    if (segments.length === 0) {
      ctx.header("Content-Range", `bytes */${file.size}`);
      return apiResponse.error(ctx, "Range Not Satisfiable", 416);
    }

    // Surface upstream failures before committing to a 206 response.
    const first = segments[0];
    const firstResponse = await openBlob(
      first.chunk,
      { start: first.start, end: first.end },
      ctx.req.raw.signal,
    );
    if (!firstResponse?.body) {
      return apiResponse.error(ctx, "Storage is unavailable", 502);
    }

    let segmentIndex = 0;
    let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
    let nextResponse: Response | null = firstResponse;

    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        while (true) {
          let current = reader;
          if (!current) {
            if (segmentIndex >= segments.length) {
              controller.close();
              return;
            }

            if (!nextResponse) {
              const segment = segments[segmentIndex];
              nextResponse = await openBlob(
                segment.chunk,
                { start: segment.start, end: segment.end },
                ctx.req.raw.signal,
              );
              if (!nextResponse?.body) {
                controller.error(new Error("Storage is unavailable"));
                return;
              }
            }

            const response = nextResponse;
            nextResponse = null;
            current =
              response.body!.getReader() as ReadableStreamDefaultReader<Uint8Array>;
            reader = current;
          }

          const { done, value } = await current.read();
          if (done) {
            current.releaseLock();
            reader = null;
            segmentIndex++;
            continue;
          }
          controller.enqueue(value);
          return;
        }
      },
    });

    const disposition =
      ctx.req.query("inline") === "true" ? "inline" : "attachment";
    const encodedFilename = encodeURIComponent(file.name);

    return new Response(body, {
      status: 206,
      headers: {
        "Content-Range": `bytes ${start}-${end}/${file.size}`,
        "Accept-Ranges": "bytes",
        "Content-Length": (end - start + 1).toString(),
        "Content-Type": file.type || "application/octet-stream",
        "Content-Disposition": `${disposition}; filename*=UTF-8''${encodedFilename}`,
      },
    });
  } catch (error: unknown) {
    logger.error(
      `[STREAM] Error for ${fileId}:`,
      error instanceof Error ? error.message : error,
    );
    return apiResponse.error(ctx, "Internal Server Error", 500);
  }
});

export default stream;
