import { randomBytes, timingSafeEqual } from "node:crypto";
import { API_SECRET, SESSION_TTL_MS } from "../config";

/**
 * One-password sessions. The password is never stored; only a random session
 * token lives in memory. Restarting the server logs everyone out.
 */
const sessions = new Map<string, number>();

export function verifyKey(key: string): boolean {
  const provided = Buffer.from(key);
  const expected = Buffer.from(API_SECRET);
  if (provided.length !== expected.length) return false;
  return timingSafeEqual(provided, expected);
}

export function createSession(): string {
  pruneSessions();
  const token = randomBytes(32).toString("hex");
  sessions.set(token, Date.now() + SESSION_TTL_MS);
  return token;
}

export function verifySession(token: string | undefined): boolean {
  if (!token) return false;
  const expiresAt = sessions.get(token);
  if (!expiresAt) return false;
  if (Date.now() >= expiresAt) {
    sessions.delete(token);
    return false;
  }
  return true;
}

export function destroySession(token: string | undefined): void {
  if (token) sessions.delete(token);
}

export function pruneSessions(): number {
  const now = Date.now();
  let removed = 0;
  for (const [token, expiresAt] of sessions) {
    if (now >= expiresAt) {
      sessions.delete(token);
      removed++;
    }
  }
  return removed;
}
