# Neko Drive — Server

Bun + Hono + SQLite backend. See the [root README](../README.md) for setup and
the full API table.

```bash
bun run dev       # watch mode
bun run typecheck # tsc
bun run test      # in-process API tests (in-memory DB, local storage)
```

Configuration lives in `server/.env`; see `.env.example`.
