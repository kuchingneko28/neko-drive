/**
 * One-time migration: re-encrypt files that were uploaded with the old v2
 * master password (PBKDF2 100k) so they open with the current vault password.
 *
 * Run with the server stopped:
 *   bun run migrate --dry-run
 *   bun run migrate
 *
 * The old password is read from LEGACY_MASTER_KEY, or from VITE_MASTER_KEY in
 * client/.env. It is never logged.
 */
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { API_SECRET, STORAGE } from "../config";
import db from "../db";
import {
  flushDeletions,
  queueChunkDeletions,
  queueDeletions,
} from "../lib/deletions";
import { logger } from "../lib/logger";
import { openBlob, putBlob } from "../lib/storage";
import type { ChunkMetadata } from "../types";

const LEGACY_ITERATIONS = 100_000;
const CURRENT_ITERATIONS = 600_000;
const encoder = new TextEncoder();

interface FileRow {
  id: string;
  name: string;
  size: number;
  iv: string;
  salt: string;
  kdf_iterations: number | null;
}

interface NewChunk {
  idx: number;
  id: string;
  channelId: string;
  size: number;
  url: string | null;
}

function hexToBytes(hex: string): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function chunkIv(fileIvHex: string, index: number): Uint8Array<ArrayBuffer> {
  const iv = hexToBytes(fileIvHex);
  if (iv.length !== 16) throw new Error("Invalid file IV");
  iv[12] = (index >>> 24) & 0xff;
  iv[13] = (index >>> 16) & 0xff;
  iv[14] = (index >>> 8) & 0xff;
  iv[15] = index & 0xff;
  return iv;
}

async function deriveKey(
  password: string,
  saltHex: string,
  iterations: number,
): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey(
    "raw",
    encoder.encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const bits = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      salt: hexToBytes(saltHex),
      iterations,
      hash: "SHA-256",
    },
    material,
    256,
  );
  return crypto.subtle.importKey("raw", bits, { name: "AES-GCM" }, false, [
    "encrypt",
    "decrypt",
  ]);
}

function readLegacyKey(): string {
  const fromEnv = process.env.LEGACY_MASTER_KEY?.trim();
  if (fromEnv) return fromEnv;

  const candidates = [
    resolve(process.cwd(), "../client/.env"),
    resolve(process.cwd(), "client/.env"),
  ];
  for (const path of candidates) {
    if (!existsSync(path)) continue;
    for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
      const match = line.match(/^\s*VITE_MASTER_KEY\s*=\s*(.+)\s*$/);
      if (match) {
        return match[1].trim().replace(/^["']|["']$/g, "");
      }
    }
  }
  return "";
}

async function readChunk(chunk: ChunkMetadata): Promise<ArrayBuffer> {
  const response = await openBlob(chunk);
  if (!response) throw new Error(`chunk ${chunk.idx} is unavailable`);
  return response.arrayBuffer();
}

async function decryptChunk(
  key: CryptoKey,
  data: ArrayBuffer,
  fileIv: string,
  index: number,
): Promise<ArrayBuffer> {
  return crypto.subtle.decrypt(
    { name: "AES-GCM", iv: chunkIv(fileIv, index) },
    key,
    data,
  );
}

async function encryptChunk(
  key: CryptoKey,
  data: ArrayBuffer,
  fileIv: string,
  index: number,
): Promise<ArrayBuffer> {
  return crypto.subtle.encrypt(
    { name: "AES-GCM", iv: chunkIv(fileIv, index) },
    key,
    data,
  );
}

async function migrateFile(
  file: FileRow,
  sourceKeys: CryptoKey[],
  targetKey: CryptoKey,
  newIv: string,
  newSalt: string,
  dryRun: boolean,
): Promise<void> {
  const chunks = db
    .prepare(
      `SELECT id, idx, message_id, channel_id, size, url
       FROM chunks WHERE file_id = ? ORDER BY idx ASC`,
    )
    .all(file.id) as ChunkMetadata[];

  if (chunks.length === 0) {
    logger.warn(`Skipping ${file.name}: no chunks`);
    return;
  }

  // Pick the source key by trying the first chunk with each candidate.
  const first = chunks[0];
  const firstData = await readChunk(first);
  let sourceKey: CryptoKey | null = null;
  let firstPlain: ArrayBuffer | null = null;

  for (const candidate of sourceKeys) {
    try {
      firstPlain = await decryptChunk(candidate, firstData, file.iv, first.idx);
      sourceKey = candidate;
      break;
    } catch {
      // Try the next candidate.
    }
  }

  if (!sourceKey || !firstPlain) {
    throw new Error("cannot decrypt with the legacy or current password");
  }

  if (dryRun) {
    logger.info(`Would migrate: ${file.name}`);
    return;
  }

  const newChunks: NewChunk[] = [];

  try {
    for (const chunk of chunks) {
      const plain =
        chunk.idx === first.idx && firstPlain
          ? firstPlain
          : await decryptChunk(
              sourceKey,
              await readChunk(chunk),
              file.iv,
              chunk.idx,
            );
      const encrypted = await encryptChunk(targetKey, plain, newIv, chunk.idx);
      const stored = await putBlob(
        encrypted,
        `chunk_${file.id}_${chunk.idx}.bin`,
      );
      newChunks.push({
        idx: chunk.idx,
        id: stored.id,
        channelId: stored.channelId,
        size: stored.size,
        url: stored.url,
      });
    }

    const replace = db.transaction(() => {
      db.run("DELETE FROM chunks WHERE file_id = ?", [file.id]);
      const insert = db.prepare(
        `INSERT INTO chunks (file_id, idx, message_id, channel_id, size, url)
         VALUES (?, ?, ?, ?, ?, ?)`,
      );
      for (const chunk of newChunks) {
        insert.run(
          file.id,
          chunk.idx,
          chunk.id,
          chunk.channelId,
          chunk.size,
          chunk.url,
        );
      }
      db.run(
        "UPDATE files SET iv = ?, salt = ?, kdf_iterations = ? WHERE id = ?",
        [newIv, newSalt, CURRENT_ITERATIONS, file.id],
      );
    });
    replace();

    queueChunkDeletions(chunks);
    logger.info(`Migrated: ${file.name}`);
  } catch (error) {
    // Never leave newly uploaded blobs behind if the swap failed.
    for (const chunk of newChunks) {
      queueDeletions([chunk.id], chunk.channelId);
    }
    throw error;
  }
}

async function main() {
  const dryRun = process.argv.includes("--dry-run");
  const legacyPassword = readLegacyKey();
  if (!legacyPassword) {
    logger.error(
      "No legacy password found. Set LEGACY_MASTER_KEY or add VITE_MASTER_KEY to client/.env.",
    );
    process.exitCode = 1;
    return;
  }

  const files = db
    .prepare(
      `SELECT id, name, size, iv, salt, kdf_iterations
       FROM files
       WHERE status IN ('active', 'trashed')
         AND iv IS NOT NULL AND iv != ''
         AND salt IS NOT NULL AND salt != ''
         AND (kdf_iterations IS NULL OR kdf_iterations < ?)
       ORDER BY created_at ASC`,
    )
    .all(CURRENT_ITERATIONS) as FileRow[];

  if (files.length === 0) {
    logger.info("Nothing to migrate.");
    return;
  }

  logger.info(
    `Found ${files.length} encrypted file(s) to migrate` +
      (dryRun ? " (dry run)" : "") +
      ` [storage: ${STORAGE}]`,
  );

  let migrated = 0;
  let failed = 0;

  for (const file of files) {
    try {
      const storedIterations = file.kdf_iterations ?? LEGACY_ITERATIONS;
      const legacyKey = await deriveKey(
        legacyPassword,
        file.salt,
        storedIterations,
      );
      const currentOldKey = await deriveKey(
        API_SECRET,
        file.salt,
        storedIterations,
      );
      const newIv = bytesToHex(crypto.getRandomValues(new Uint8Array(16)));
      const newSalt = bytesToHex(crypto.getRandomValues(new Uint8Array(32)));
      const targetKey = await deriveKey(
        API_SECRET,
        newSalt,
        CURRENT_ITERATIONS,
      );

      await migrateFile(
        file,
        [legacyKey, currentOldKey],
        targetKey,
        newIv,
        newSalt,
        dryRun,
      );
      migrated++;
    } catch (error) {
      failed++;
      logger.error(
        `Failed: ${file.name}:`,
        error instanceof Error ? error.message : error,
      );
    }
  }

  // Let queued old-blob deletions drain before the process exits.
  for (let i = 0; i < 5; i++) {
    await flushDeletions(500);
    const pending = db.prepare("SELECT 1 FROM deletions LIMIT 1").get() as
      { 1: number } | undefined;
    if (!pending) break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }

  logger.info(
    `Done: ${migrated} migrated, ${failed} failed` +
      (dryRun ? " (dry run, no changes)" : ""),
  );
  if (failed > 0) process.exitCode = 1;
}

await main();
