# Neko Drive — Audit & v3 Direction

**Decision:** evolve the current app into a **one-password encrypted vault**. Keep the
stack, delete the clever-but-fragile parts, fix the real bugs. No plugin system, no
multi-tenant auth, no microservices.

## The concept (v3)

> One password. One Bun process. One SQLite file. One byte store.
> Uploads are encrypted in the browser; the server and the byte store only ever see
> opaque chunks.

Storage is chosen with one env var:

- `STORAGE=local` — a folder on disk (default for dev, and a safe exit hatch).
- `STORAGE=discord` — the original concept, now behind the same tiny interface.

That is the whole "new idea": the vault is the product, Discord is just one dumb disk.

## What changed vs. v2

1. **No secrets in the browser bundle.** `VITE_API_SECRET` / `VITE_MASTER_KEY` are gone.
   You unlock with one password; the server sets an httpOnly session cookie, and the
   browser derives the encryption key from the same password.
2. **No media tokens.** Media is same-origin and authenticated by the session cookie, so
   the whole token module disappears.
3. **Storage is a 4-function adapter** (`put`, `open`, `delete`, `health`), with exactly
   two implementations. No registry, no plugins.
4. **Boring reliability:** foreign keys on, finalize checks, Discord 429/backoff, a
   persistent delete outbox, and WAL-safe backups (`VACUUM INTO`).
5. **Less UI machinery:** GSAP and cross-tab broadcast code removed; CSS transitions and
   one transfer context remain.

## Round 2 — performance and day-to-day UX

- **Worker:** PBKDF2 now runs **once** in the main thread and the derived key is shared
  with the pool (previously every worker derived it separately). New uploads use 600k
  iterations; the count is stored per file so old 100k files still open.
- **Worker protocol:** every job has an id, so a reply can never be matched to the wrong
  chunk, and errors/timeouts reject cleanly.
- **Upload queue:** per-file rows with pause, resume, retry, and real resumption across
  reloads. `init` is now idempotent for the same pending upload, so it no longer deletes
  chunks when the user pauses and resumes.
- **UI:** multi-select + bulk trash/delete, Escape to clear selection, ETA in the transfer
  widget, storage backend in the sidebar, reduced-motion support.
- **Server guardrails:** global login throttle, security headers, optional
  `MAX_FILE_BYTES`, and exact-size finalize checks for unencrypted uploads.
- **Bug fix:** unencrypted preview URLs used `&inline=true` without a `?`, so previews
  could download instead of render.

## Round 3 — audit fixes

- **Checkbox:** replaced the native `accent-color` checkbox (low-contrast checkmark in
  dark mode) with a small controlled `Checkbox` component using `primary` +
  `primary-foreground`, plus an indeterminate state for partial selection.
- **Old vault data:** added `bun run migrate` / `migrate:dry`. It reads the old
  `VITE_MASTER_KEY` (or `LEGACY_MASTER_KEY`) and re-encrypts 100k-iteration files with
  the current password at 600k. The legacy-key UI fallback was deliberately dropped.
- **FTS repair:** the search index is derived data and is rebuilt at startup. Old DBs
  can have FTS drift that makes `UPDATE files` triggers fail with
  `database disk image is malformed`; the rebuild fixes it safely.
- **Delete safety:** a second plain delete can no longer permanently remove a trashed
  file; the client must send `?permanent=true`. Double-clicking the confirm button is
  guarded in all delete dialogs.
- **Upload UX:** the floating transfer widget is hidden while the upload dialog is open,
  and a single-file upload shows only one progress bar.
- **Actions:** the 3-dot menu is no longer replaced by a spinner during preview/download,
  so it stays clickable. Duplicate preview/download clicks are ignored.
- **Drive feel:** double-click a row (or press Enter) to open the file; unknown types
  download instead of previewing.
- **Session expiry:** any API `401` now locks the vault and clears the tab key instead of
  leaving the UI in a broken authenticated state.
- **UI state:** page/selection resets on view/search changes are derived during render
  instead of via effects; stale selections are filtered out after deletes.
- **Downloads:** prefetched chunk promises that are never awaited can no longer surface as
  unhandled rejections; wrong-password decrypts are not retried three times.
- **Upload:** empty batches are ignored; ETA/chunk counters reset per file; cancel clears
  the resume target.
- **Server:** added a range/inline stream test; exact IV length and IV/salt pairing are
  validated; `download`/`stream` refuse `pending` files.
- **Tooling:** `client` lint is clean; fixed the unused test import and explicit `any`.

## Round 4 — final review, benchmark, browser smoke

- **Benchmark (this machine):** PBKDF2-SHA256 600k ≈ 77 ms; AES-GCM 8 MiB ≈ 8 ms
  encrypt / 6 ms decrypt. The key is derived once per file, not per worker.
- **Browser smoke (headless Chromium):** 3-dot menu opens, preview opens and shows the
  image, exactly **1** download request, double-click delete sends exactly **1** DELETE,
  permanent delete sends `?permanent=true`, and a single-file upload shows **1** progress
  bar / **1** percentage.
- **Upload probe:** new uploads no longer trigger a harmless `GET /files/:id` 404; the
  chunk list is checked first.
- **Cancellation:** upstream Discord reads now receive the client's abort signal, so
  closing a download stops the upstream transfer instead of downloading into the void.
- **Drive behavior:** double-click or Enter opens a row; unknown types download.
- **Live DB after migration:** all encrypted files at 600k, integrity `ok`, no queued
  deletions. A previously failing PNG was decrypted live as a valid 543,660-byte image.
- **Tests:** 98 client + 12 server, build and lint clean.

## Bugs fixed in this pass

| Severity | Bug                                                                       |
| -------- | ------------------------------------------------------------------------- |
| Critical | A leaked media token could call the **entire** API (delete/upload/backup) |
| Critical | API secret + master key were compiled into the JS bundle                  |
| Critical | WAL DB copied without `-wal`; backups could be stale/corrupt              |
| Critical | `PRAGMA foreign_keys` was off; deleting files orphaned chunk rows         |
| High     | No Discord 429/backoff; fire-and-forget deletes were lost forever         |
| High     | `finalize` accepted incomplete uploads                                    |
| High     | Upload had no per-chunk retry                                             |
| Medium   | GSAP/dependency drift broke `bun run build`                               |
| Medium   | Three lockfiles and duplicated scripts                                    |

## Deliberately not doing (YAGNI)

- Users/roles/OAuth/passkeys — it is a personal vault.
- Content-addressed dedup — nice, not needed; adds a manifest and key complexity.
- Encrypted metadata index — the server already sees sizes/timestamps; revisit only if
  the threat model changes.
- Postgres/S3/Docker/OpenAPI/metrics — one process + one SQLite file is the feature.
- Streaming decrypt to disk — keep chunked blob for now; revisit when multi-GB is real.

## Threat model (honest version)

The server serves the client, so a malicious server could capture the password at unlock.
This protects against **Discord/the byte store** and casual access, not against a hostile
host. True zero-knowledge needs a separately installed client — out of scope.

## Next (only if needed)

1. Encrypted manifest + content hashes (integrity + dedup).
2. Streaming decrypt to disk (File System Access API) for very large files.
3. Grid view / thumbnails.
