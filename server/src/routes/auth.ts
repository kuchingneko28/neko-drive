import { Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { SESSION_TTL_MS, STORAGE } from "../config";
import {
  createSession,
  destroySession,
  verifyKey,
  verifySession,
} from "../lib/auth";
import { apiResponse } from "../lib/response";
import { logger } from "../lib/logger";

const COOKIE = "neko_session";
const auth = new Hono();

// Single-user vault: a simple global throttle is enough (and avoids trusting
// spoofable proxy headers).
const MAX_FAILURES = 10;
const WINDOW_MS = 5 * 60 * 1000;
let failures = 0;
let windowStartedAt = Date.now();

function failedTooOften(): boolean {
  if (Date.now() - windowStartedAt > WINDOW_MS) {
    failures = 0;
    windowStartedAt = Date.now();
  }
  return failures >= MAX_FAILURES;
}

auth.post("/login", async (ctx) => {
  if (failedTooOften()) {
    return apiResponse.error(ctx, "Too many attempts. Try again later.", 429);
  }

  const body = (await ctx.req.json().catch(() => ({}))) as { key?: string };
  if (!body.key || !verifyKey(body.key)) {
    failures++;
    logger.warn("Failed unlock attempt");
    return apiResponse.error(ctx, "Invalid password", 401);
  }

  failures = 0;
  windowStartedAt = Date.now();

  const token = createSession();
  const forwardedProto = ctx.req.header("x-forwarded-proto");
  const secure =
    new URL(ctx.req.url).protocol === "https:" || forwardedProto === "https";

  setCookie(ctx, COOKIE, token, {
    httpOnly: true,
    sameSite: "Strict",
    secure,
    path: "/",
    maxAge: Math.floor(SESSION_TTL_MS / 1000),
  });

  return apiResponse.success(ctx, { authenticated: true, storage: STORAGE });
});

auth.post("/logout", (ctx) => {
  destroySession(getCookie(ctx, COOKIE));
  deleteCookie(ctx, COOKIE, { path: "/" });
  return apiResponse.success(ctx, { authenticated: false });
});

auth.get("/me", (ctx) => {
  const authenticated = verifySession(getCookie(ctx, COOKIE));
  return apiResponse.success(ctx, { authenticated, storage: STORAGE });
});

export default auth;
