import { randomBytes } from "node:crypto";
import { mkdirSync, unlinkSync } from "node:fs";
import { basename, join } from "node:path";
import { DISCORD_CHANNEL_ID, LOCAL_STORAGE_DIR, STORAGE } from "../config";
import {
  checkDiscordHealth,
  deleteDiscordMessage,
  uploadToDiscord,
} from "./discord";
import { logger } from "./logger";
import { resolveChunkUrlWithFallback } from "./refresh-url";
import type { ChunkMetadata } from "../types";

export interface StoredBlob {
  id: string;
  url: string | null;
  channelId: string;
  size: number;
}

export interface ByteRange {
  start: number;
  end: number;
}

/**
 * The entire storage contract: put one blob, open one blob, delete blobs.
 * `STORAGE` picks the implementation; there is no plugin registry.
 */
export function ensureStorage(): void {
  if (STORAGE === "local") {
    mkdirSync(join(LOCAL_STORAGE_DIR, "blobs"), { recursive: true });
  }
}

export async function putBlob(
  buffer: ArrayBuffer,
  filename: string,
  signal?: AbortSignal,
): Promise<StoredBlob> {
  if (STORAGE === "local") {
    const dir = join(LOCAL_STORAGE_DIR, "blobs");
    mkdirSync(dir, { recursive: true });
    const id = `${randomBytes(16).toString("hex")}.bin`;
    const path = join(dir, id);
    await Bun.write(path, buffer);
    return { id, url: null, channelId: "local", size: buffer.byteLength };
  }

  const attachment = await uploadToDiscord(buffer, filename, signal);
  return {
    id: attachment.id,
    url: attachment.url,
    channelId: DISCORD_CHANNEL_ID,
    size: attachment.size,
  };
}

export async function openBlob(
  chunk: ChunkMetadata,
  range?: ByteRange,
  signal?: AbortSignal,
): Promise<Response | null> {
  if (chunk.channel_id === "local") {
    const name = basename(chunk.message_id);
    const file = Bun.file(join(LOCAL_STORAGE_DIR, "blobs", name));
    if (!(await file.exists())) return null;
    const body =
      range !== undefined
        ? file.slice(range.start, range.end + 1)
        : (file as unknown as Blob);
    return new Response(body, {
      status: range !== undefined ? 206 : 200,
      headers: {
        "Content-Type": "application/octet-stream",
        "Content-Length": String(
          range !== undefined ? range.end - range.start + 1 : file.size,
        ),
      },
    });
  }

  const url = await resolveChunkUrlWithFallback(chunk);
  if (!url) return null;

  const timeout = AbortSignal.timeout(120_000);
  const response = await fetch(url, {
    headers:
      range !== undefined
        ? { Range: `bytes=${range.start}-${range.end}` }
        : undefined,
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });

  return response.ok ? response : null;
}

export async function deleteBlob(
  id: string,
  channelId?: string | null,
): Promise<void> {
  const isLocal =
    channelId === "local" || (channelId == null && STORAGE === "local");
  if (isLocal) {
    const name = basename(id);
    try {
      unlinkSync(join(LOCAL_STORAGE_DIR, "blobs", name));
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT") throw error;
    }
    return;
  }

  await deleteDiscordMessage(id, channelId || DISCORD_CHANNEL_ID);
}

export async function storageHealth(): Promise<string> {
  if (STORAGE === "local") {
    try {
      mkdirSync(join(LOCAL_STORAGE_DIR, "blobs"), { recursive: true });
      return "online (local)";
    } catch (error) {
      logger.error("Local storage is not writable:", error);
      return "offline (local)";
    }
  }
  return checkDiscordHealth();
}
