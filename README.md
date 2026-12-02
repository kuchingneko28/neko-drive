# Neko Drive

A small, self-hosted **encrypted vault**. One password, one Bun process, one SQLite
file, one place to put bytes. Files are encrypted in the browser and split into
chunks; the server only ever stores opaque blobs.

The backend is deliberately replaceable with one env var:

- `STORAGE=local` — a folder on disk. **Start here; no Discord needed.**
- `STORAGE=discord` — the original idea: chunks live as attachments in a Discord channel.

Current status: v3.0.0, clean lint, **98 client + 12 server tests**, browser smoke
tests passing.

## Why this exists

Most "Discord drives" are clever but brittle: secrets in the bundle, no retries,
no rate-limit handling, backups that miss the WAL. Neko Drive keeps the fun part
(dumb storage + client-side crypto) and removes the fragile parts.

## Features

- **One password** — unlocks the API and derives the AES-256-GCM key
  (PBKDF2-SHA256, 600k iterations). Kept in this tab, never in the bundle, never
  stored by the server.
- **Resumable uploads** — 8 MiB chunks, per-chunk retry, an upload queue with
  pause/resume/retry, and resumption across reloads.
- **Streaming downloads** — the server prefetches chunks ahead; encrypted files are
  decrypted in a Web Worker.
- **Preview** — images, video, audio, PDF and text. Double-click a row (or press
  Enter) to open it.
- **Drive basics** — search (FTS5), sort, pagination, trash/restore/empty, rename,
  multi-select, and bulk trash/delete.
- **Boring reliability** — foreign keys on, finalize validation, Discord
  429/backoff, a durable delete outbox, WAL-safe backups, and FTS repair at boot.
- **Small UI** — React 19, Tailwind 4, shadcn, CSS transitions. No animation library.
- **One-time migration** — old v2 files (100k PBKDF2) are re-encrypted to the current
  password (600k) with `bun run migrate`.

## Quick start (local storage)

**Prereqs:** [Bun](https://bun.sh) v1.2+.

```bash
bun run setup

cp server/.env.example server/.env
# edit server/.env:
#   STORAGE=local
#   API_SECRET=<long random password>

bun run dev
```

Open <http://localhost:5173> and unlock with `API_SECRET`.

Production: `bun run build && bun run start`, then open <http://localhost:3000>.

## Discord storage

Set the following in `server/.env`:

```env
STORAGE=discord
DISCORD_BOT_TOKEN=...
DISCORD_CHANNEL_ID=...
DISCORD_BACKUP_CHANNEL_ID=...   # optional; backups are skipped without it
```

Then restart. Existing local chunks are not moved automatically.

## Configuration (`server/.env`)

| Variable                    | Default          | Purpose                                               |
| --------------------------- | ---------------- | ----------------------------------------------------- |
| `API_SECRET`                | **required**     | Your vault password (API + encryption)                |
| `STORAGE`                   | `discord`        | `local` or `discord`                                  |
| `LOCAL_STORAGE_DIR`         | `./neko-storage` | Blobs + local backups                                 |
| `DB_PATH`                   | `./neko.db`      | SQLite file                                           |
| `PORT`                      | `3000`           | Listen port                                           |
| `NODE_ENV`                  | `development`    | `production` serves `client/dist` and requires config |
| `DISCORD_BOT_TOKEN`         | —                | Required for `STORAGE=discord`                        |
| `DISCORD_CHANNEL_ID`        | —                | Required for `STORAGE=discord`                        |
| `DISCORD_BACKUP_CHANNEL_ID` | —                | Optional snapshot channel                             |
| `STALE_PENDING_MS`          | `86400000`       | Age before unfinished uploads are swept               |
| `MAX_FILE_BYTES`            | `0`              | Optional per-file size cap (0 = unlimited)            |
| `DEBUG`                     | `false`          | Verbose logs                                          |

The client needs **no** environment variables. It always talks to `/api` on the
same origin (Vite proxies it in development).

## Scripts

| Command                     | What it does                             |
| --------------------------- | ---------------------------------------- |
| `bun run dev`               | Server + client with watch mode          |
| `bun run build`             | Client build + server typecheck          |
| `bun run start`             | Production server                        |
| `bun run test`              | Client + server tests                    |
| `bun run setup`             | Install workspaces and build             |
| `bun run migrate:dry`       | List old v2 files that would be migrated |
| `bun run migrate`           | Re-encrypt old v2 files with the new key |
| `bun run --cwd client lint` | ESLint (client)                          |

## How it works

```
Browser                                  Server                     Backend
───────                                  ──────                     ───────
file ── split ── encrypt (AES-GCM) ──►  /api/upload/.../chunk ──►  local file
                                          message id + url ──►      or Discord
                                          SQLite
download ◄── decrypt (worker) ◄── /api/download/:id ◄── chunks
preview  ◄── /api/stream/file/:id (cookie auth, Range) ◄── chunks
```

- A file's IV + salt + PBKDF2 iteration count are stored in SQLite; the key is
  derived in the browser from your password.
- Unencrypted uploads are supported for media previews. Encrypted previews are
  downloaded and decrypted into a blob first.
- The server only sees ciphertext, chunk sizes, and timestamps.

## Storage lifecycle

```
pending ──finalize──► active ──trash──► trashed ──permanent──► gone
   │                     │                 │
   └─ swept after 24h    └─ restore ◄──────┘
```

- **pending** uploads are swept after `STALE_PENDING_MS`; their blobs are queued for
  deletion.
- **active** files can be previewed, renamed, and downloaded.
- **trashed** files can be restored or permanently deleted. Permanent deletion
  requires `DELETE /files/:id?permanent=true`, so a repeated plain delete cannot
  destroy data by accident.
- Blob deletions go through a durable outbox and are retried.
- Backups use `VACUUM INTO` (WAL-safe); local keeps the 3 newest snapshots, Discord
  keeps the latest backup message.

## Project layout

```
client/                 React + Vite
  src/lib/              api, vault key, transfer manager, crypto worker
  src/components/       UI (file list, dialogs, upload queue, unlock screen)
  src/hooks/            upload/download/files/theme/health hooks
server/                 Bun + Hono + bun:sqlite
  src/routes/           auth, upload, files, download, stream, system
  src/lib/              storage adapter, Discord client, auth, backup, outbox
  src/db/               schema (FK + FTS5), migrations, FTS repair
  src/scripts/          one-time legacy migration
docs/AUDIT.md           audit history, fixes, and YAGNI guardrails
```

## API

All routes are under `/api` and require the session cookie (or `Authorization:
<password>` for CLI use), except login/me.

| Method | Route                            | Purpose                                             |
| ------ | -------------------------------- | --------------------------------------------------- |
| POST   | `/auth/login`                    | `{ key }` → session cookie                          |
| POST   | `/auth/logout`                   | Clear the session                                   |
| GET    | `/auth/me`                       | `{ authenticated, storage }`                        |
| POST   | `/upload/file/init`              | Start or resume an upload                           |
| POST   | `/upload/file/:id/chunk`         | Store one chunk                                     |
| GET    | `/upload/file/:id/chunks`        | Uploaded chunk indexes (resume)                     |
| POST   | `/upload/file/:id/finalize`      | Validate + mark active                              |
| POST   | `/upload/file/:id/abort`         | Cancel and queue cleanup                            |
| GET    | `/files`                         | List (`limit`, `offset`, `status`, `sort`, `order`) |
| GET    | `/files/search?q=`               | FTS5 search                                         |
| GET    | `/files/:id`                     | Metadata + chunks                                   |
| PATCH  | `/files/:id`                     | Rename                                              |
| POST   | `/files/:id/restore`             | Restore from trash                                  |
| DELETE | `/files/:id`                     | Trash a file                                        |
| DELETE | `/files/:id?permanent=true`      | Permanently delete a trashed file                   |
| DELETE | `/files/trash`                   | Empty trash                                         |
| GET    | `/download/:id`                  | Stream whole file (resume via `start_chunk`)        |
| GET    | `/stream/file/:id`               | Range streaming for previews                        |
| GET    | `/system/health` `/system/stats` | Status                                              |
| POST   | `/system/backup`                 | Snapshot the database                               |

## Tests

```bash
bun run test          # client + server
bun run build         # client build + server typecheck
bun run --cwd client lint
```

Server tests run against an in-memory DB with local storage. The test suite covers
auth, uploads, resume idempotency, finalize validation, IV validation, range/inline
streaming, FTS search/rename, and delete cascades.

## Upgrading from 2.x

- `VITE_API_SECRET` and `VITE_MASTER_KEY` are gone from the client. Keep
  `client/.env` until the migration below has finished.
- Old files were encrypted with `VITE_MASTER_KEY`. Run the one-time migration to
  re-encrypt them with the current `API_SECRET`:

```bash
# stop the server first
bun run migrate:dry   # list what would change
bun run migrate       # re-encrypt old files
```

The migration reads `LEGACY_MASTER_KEY`, or `VITE_MASTER_KEY` from
`client/.env`. It never prints the key. After it succeeds, you can delete
`client/.env`.

- A repeated plain delete can no longer permanently remove a trashed file; the
  client now sends `?permanent=true` for “Delete Forever”.
- The session cookie replaced media tokens; no action needed.

## Troubleshooting

**“This file uses an older password. Run `bun run migrate`…”**

Old v2 files are still on the 100k key. Stop the server, run `bun run migrate`, then
reload. `bun run migrate:dry` shows which files remain.

**`database disk image is malformed` while renaming/migrating**

The FTS index drifted; it is derived data. The server rebuilds FTS at startup, and
the migration also repairs it. Run `bun run migrate` again after an upgrade.

**Upload seems stuck**

Open the upload dialog and use Pause → Resume. Interrupted uploads can also be
resumed by selecting the same file again; the server keeps the chunks.

**“File ID already exists and is active”**

That exact name/size/mtime is already uploaded. Rename/delete the existing file or
re-upload after modifying it.

**Discord 429s / slow uploads**

The Discord client retries 429/5xx with backoff. Large files upload sequentially per
chunk, so expect rate limits on busy channels.

**Locked out after restart**

Sessions are in memory by design. Unlock again with `API_SECRET`.

## Threat model (honest)

Encryption protects file contents from the backend (Discord or disk) and from
casual access. The server serves the client, so a malicious host could capture the
password at unlock. True zero-knowledge needs a separately installed client.
One password is a deliberate trade-off for a personal, single-user vault.

## Notes

This project is for learning. Discord's Terms of Service may restrict using their
platform as a storage backend. Use `STORAGE=local` if that matters to you.
