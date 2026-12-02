const env = process.env;

function int(value: string | undefined, fallback: number): number {
  const parsed = parseInt(value ?? "", 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export const NODE_ENV = env.NODE_ENV ?? "development";
export const IS_PRODUCTION = NODE_ENV === "production";
export const VERSION = "3.0.0";

export const PORT = int(env.PORT, 3000);
export const IDLE_TIMEOUT = int(env.IDLE_TIMEOUT, 255);
export const STALE_PENDING_MS = int(env.STALE_PENDING_MS, 24 * 60 * 60 * 1000);

// The one password: API access + client-side encryption key. Never shipped to
// the browser — the client asks for it once and stores it in sessionStorage.
export const API_SECRET = env.API_SECRET ?? "";

export const STORAGE: "discord" | "local" =
  env.STORAGE === "local" ? "local" : "discord";

export const DB_PATH = env.DB_PATH || `${process.cwd()}/neko.db`;
export const LOCAL_STORAGE_DIR =
  env.LOCAL_STORAGE_DIR || `${process.cwd()}/neko-storage`;

export const DISCORD_BOT_TOKEN = env.DISCORD_BOT_TOKEN ?? "";
export const DISCORD_CHANNEL_ID = env.DISCORD_CHANNEL_ID ?? "";
export const DISCORD_BACKUP_CHANNEL_ID = env.DISCORD_BACKUP_CHANNEL_ID ?? "";

export const DEBUG = env.DEBUG === "true";
export const SESSION_TTL_MS = int(env.SESSION_TTL_MS, 7 * 24 * 60 * 60 * 1000);
export const MAX_BACKUP_BYTES = int(env.MAX_BACKUP_BYTES, 9_500_000);
// 0 means unlimited. Set a byte cap to protect local disk / a Discord channel.
export const MAX_FILE_BYTES = int(env.MAX_FILE_BYTES, 0);

if (!API_SECRET) {
  throw new Error(
    "API_SECRET is required. Set it in server/.env — it is your vault password.",
  );
}

if (STORAGE === "discord" && (!DISCORD_BOT_TOKEN || !DISCORD_CHANNEL_ID)) {
  throw new Error(
    "STORAGE=discord requires DISCORD_BOT_TOKEN and DISCORD_CHANNEL_ID. " +
      "Set them in server/.env, or use STORAGE=local.",
  );
}
