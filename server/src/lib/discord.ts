/**
 * Minimal Discord client. Every call goes through `discordFetch`, which
 * respects 429/Retry-After and retries transient 5xx errors.
 */
import { DISCORD_BOT_TOKEN, DISCORD_CHANNEL_ID } from "../config";
import { logger } from "./logger";

const API = "https://discord.com/api/v10";
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export interface DiscordAttachment {
  id: string;
  url: string;
  filename: string;
  size: number;
}

export async function discordFetch(
  url: string,
  init: RequestInit = {},
  attempts = 4,
): Promise<Response> {
  let lastError: unknown;

  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      const response = await fetch(url, init);

      if (response.status === 429) {
        const body = (await response
          .clone()
          .json()
          .catch(() => null)) as { retry_after?: number } | null;
        const retryAfter =
          body?.retry_after ??
          Number(response.headers.get("Retry-After") ?? "1");
        const waitMs = Math.min(Math.max(retryAfter * 1000, 250), 30_000);
        logger.warn(
          `Discord rate limited; retrying in ${Math.round(waitMs)}ms`,
        );
        await sleep(waitMs);
        continue;
      }

      if (response.status >= 500 || response.status === 408) {
        const waitMs = Math.min(500 * 2 ** attempt + Math.random() * 250, 8000);
        await sleep(waitMs);
        continue;
      }

      return response;
    } catch (error) {
      lastError = error;
      const waitMs = Math.min(500 * 2 ** attempt + Math.random() * 250, 8000);
      await sleep(waitMs);
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error("Discord request failed after retries");
}

export async function uploadToDiscord(
  buffer: ArrayBuffer,
  filename: string,
  signal?: AbortSignal,
): Promise<DiscordAttachment> {
  const formData = new FormData();
  formData.append("files[0]", new Blob([buffer]), filename);

  const response = await discordFetch(
    `${API}/channels/${DISCORD_CHANNEL_ID}/messages`,
    {
      method: "POST",
      headers: { Authorization: `Bot ${DISCORD_BOT_TOKEN}` },
      body: formData,
      signal,
    },
  );

  if (!response.ok) {
    throw new Error(`Discord upload failed: ${response.status}`);
  }

  const data = (await response.json()) as {
    id: string;
    attachments?: { url: string; filename: string; size: number }[];
  };
  const attachment = data.attachments?.[0];
  if (!attachment) throw new Error("Discord returned no attachment");

  return {
    id: data.id,
    url: attachment.url,
    filename: attachment.filename,
    size: attachment.size,
  };
}

export async function deleteDiscordMessage(
  messageId: string,
  channelId = DISCORD_CHANNEL_ID,
): Promise<void> {
  const response = await discordFetch(
    `${API}/channels/${channelId}/messages/${messageId}`,
    {
      method: "DELETE",
      headers: { Authorization: `Bot ${DISCORD_BOT_TOKEN}` },
    },
  );

  // 404 means it is already gone — still a success for our purposes.
  if (!response.ok && response.status !== 404) {
    throw new Error(`Discord delete failed: ${response.status}`);
  }
}

export async function refreshDiscordUrls(urls: string[]): Promise<string[]> {
  if (urls.length === 0) return [];

  const response = await discordFetch(`${API}/attachments/refresh-urls`, {
    method: "POST",
    headers: {
      Authorization: `Bot ${DISCORD_BOT_TOKEN}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ attachment_urls: urls }),
  });

  if (!response.ok) {
    throw new Error(`Discord URL refresh failed: ${response.status}`);
  }

  const data = (await response.json()) as {
    refreshed_urls: { refreshed: string }[];
  };
  return data.refreshed_urls.map((item) => item.refreshed);
}

export async function getDiscordCDNUrl(
  messageId: string,
  channelId = DISCORD_CHANNEL_ID,
): Promise<string> {
  const response = await discordFetch(
    `${API}/channels/${channelId}/messages/${messageId}`,
    { headers: { Authorization: `Bot ${DISCORD_BOT_TOKEN}` } },
  );

  if (!response.ok) {
    throw new Error(`Failed to fetch message ${messageId}: ${response.status}`);
  }

  const data = (await response.json()) as {
    attachments?: { url?: string }[];
  };
  const url = data.attachments?.[0]?.url;
  if (!url) throw new Error(`Message ${messageId} has no attachment`);
  return url;
}

export async function checkDiscordHealth(): Promise<string> {
  try {
    const started = Date.now();
    const response = await discordFetch(`${API}/gateway`, {
      headers: { Authorization: `Bot ${DISCORD_BOT_TOKEN}` },
    });
    if (!response.ok) return `offline (${response.status})`;
    return `online (${Date.now() - started}ms)`;
  } catch {
    return "offline";
  }
}
