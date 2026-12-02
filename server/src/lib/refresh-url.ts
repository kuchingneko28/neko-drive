import db from "../db";
import { DISCORD_CHANNEL_ID } from "../config";
import { getDiscordCDNUrl, refreshDiscordUrls } from "./discord";
import { logger } from "./logger";
import type { ChunkMetadata } from "../types";

function isUrlExpiringSoon(url: string): boolean {
  const match = url.match(/[?&]ex=([0-9a-fA-F]+)/);
  if (!match) return true;
  const expiry = parseInt(match[1], 16);
  return expiry < Math.floor(Date.now() / 1000) + 300;
}

export async function resolveChunkUrlWithFallback(
  chunk: ChunkMetadata,
): Promise<string | null> {
  const { url, message_id, channel_id } = chunk;

  if (url && !isUrlExpiringSoon(url)) return url;

  const channelId = channel_id || DISCORD_CHANNEL_ID;

  try {
    if (url) {
      try {
        const [refreshed] = await refreshDiscordUrls([url]);
        if (refreshed) {
          db.run("UPDATE chunks SET url = ? WHERE message_id = ?", [
            refreshed,
            message_id,
          ]);
          return refreshed;
        }
      } catch {
        // Fall through to fetching the message directly.
      }
    }

    if (message_id && channelId) {
      const fresh = await getDiscordCDNUrl(message_id, channelId);
      if (fresh) {
        db.run(
          "UPDATE chunks SET url = ?, channel_id = ? WHERE message_id = ?",
          [fresh, channelId, message_id],
        );
        return fresh;
      }
    }
  } catch (error) {
    logger.warn(
      `Failed to refresh chunk ${chunk.idx}:`,
      error instanceof Error ? error.message : error,
    );
  }

  return null;
}
