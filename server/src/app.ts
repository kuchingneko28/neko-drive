import { Hono } from "hono";
import { serveStatic } from "hono/bun";
import { getCookie } from "hono/cookie";
import { logger } from "./lib/logger";
import { apiResponse } from "./lib/response";
import { IS_PRODUCTION } from "./config";
import { verifyKey, verifySession } from "./lib/auth";

import auth from "./routes/auth";
import download from "./routes/download";
import files from "./routes/files";
import stream from "./routes/stream";
import system from "./routes/system";
import upload from "./routes/upload";

export const app = new Hono();

const MAX_JSON_BODY = 10 * 1024 * 1024;

// Log method + path only. Query strings used to be logged, which leaked media
// tokens into stdout.
app.use("*", async (ctx, next) => {
  const started = Date.now();
  await next();
  const path = new URL(ctx.req.url).pathname;
  logger.info(
    `${ctx.req.method} ${path} ${ctx.res.status} ${Date.now() - started}ms`,
  );
});

app.use("*", async (ctx, next) => {
  ctx.header("X-Content-Type-Options", "nosniff");
  ctx.header("Referrer-Policy", "no-referrer");
  ctx.header("X-Frame-Options", "DENY");
  ctx.header("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  if (IS_PRODUCTION) {
    ctx.header(
      "Content-Security-Policy",
      [
        "default-src 'self'",
        "script-src 'self'",
        "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
        "font-src 'self' https://fonts.gstatic.com",
        "img-src 'self' data: blob:",
        "media-src 'self' blob:",
        "frame-src 'self' blob:",
        "connect-src 'self' https://fonts.googleapis.com https://fonts.gstatic.com",
        "worker-src 'self' blob:",
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'self'",
        "frame-ancestors 'none'",
      ].join("; "),
    );
  }
  await next();
});

app.use("/api/*", async (ctx, next) => {
  ctx.header("Cache-Control", "no-store");
  const contentLength = parseInt(ctx.req.header("Content-Length") || "0", 10);
  if (contentLength > MAX_JSON_BODY && !ctx.req.path.includes("/chunk")) {
    return apiResponse.error(ctx, "Request entity too large", 413);
  }
  await next();
});

// One password, two ways in: the session cookie (browser) or an
// Authorization header (CLI/tests). Login itself is the only public API route.
app.use("/api/*", async (ctx, next) => {
  const path = new URL(ctx.req.url).pathname;
  if (path === "/api/auth/login" || path === "/api/auth/me") {
    return next();
  }

  const header =
    ctx.req.header("Authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  if (header && verifyKey(header)) return next();
  if (verifySession(getCookie(ctx, "neko_session"))) return next();

  return apiResponse.error(ctx, "Unauthorized", 401);
});

app.route("/api/auth", auth);
app.route("/api/upload", upload);
app.route("/api/files", files);
app.route("/api/download", download);
app.route("/api/stream", stream);
app.route("/api/system", system);

app.all("/api/*", (ctx) => apiResponse.error(ctx, "Not Found", 404));

if (IS_PRODUCTION) {
  // Registered after API routes so API 404s stay JSON and SPA routes get HTML.
  app.use("/*", serveStatic({ root: "../client/dist" }));
  app.get("*", serveStatic({ path: "../client/dist/index.html" }));
}

app.notFound((ctx) => apiResponse.error(ctx, "Not Found", 404));
app.onError((err, ctx) => {
  logger.error("Fatal server error:", err);
  return apiResponse.error(ctx, "Internal Server Error", 500);
});
