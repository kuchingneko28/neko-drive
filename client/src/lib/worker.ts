import { hexToBytes } from "./iv";

/**
 * Worker protocol. Every job carries an id so replies can never be matched to
 * the wrong request when a worker handles several jobs in a row.
 */
interface WorkerReply<T = unknown> {
  id: number;
  type: "INIT_READY" | "CHUNK_ENCRYPTED" | "CHUNK_DECRYPTED" | "ERROR";
  payload?: T;
  error?: string;
}

export const PBKDF2_ITERATIONS = 600_000;
export const LEGACY_PBKDF2_ITERATIONS = 100_000;

let nextJobId = 1;

function waitForJob<T>(
  worker: Worker,
  id: number,
  type: WorkerReply["type"],
): Promise<T> {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timeout);
      worker.removeEventListener("message", onMessage);
      worker.removeEventListener("error", onError);
    };

    const onMessage = (event: MessageEvent<WorkerReply<T>>) => {
      const reply = event.data;
      if (!reply || reply.id !== id) return;
      if (reply.type === "ERROR") {
        cleanup();
        reject(new Error(reply.error || "Worker error"));
      } else if (reply.type === type) {
        cleanup();
        resolve(reply.payload as T);
      }
    };

    const onError = (event: ErrorEvent) => {
      cleanup();
      reject(new Error(event.message || "Worker crashed"));
    };

    const timeout = setTimeout(() => {
      cleanup();
      reject(new Error("Worker timed out"));
    }, 120_000);

    worker.addEventListener("message", onMessage);
    worker.addEventListener("error", onError);
  });
}

async function deriveRawKey(
  password: string,
  saltHex: string,
  iterations: number,
): Promise<ArrayBuffer> {
  if (!globalThis.crypto?.subtle) {
    throw new Error("Encryption requires HTTPS or localhost");
  }

  const material = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );

  return crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      salt: hexToBytes(saltHex),
      iterations,
      hash: "SHA-256",
    },
    material,
    256,
  );
}

export function createEncryptionWorker(): Worker {
  return new Worker(
    new URL("../workers/processor.worker.ts", import.meta.url),
    { type: "module" },
  );
}

function initWorkerWithKey(worker: Worker, key: ArrayBuffer): Promise<void> {
  const id = nextJobId++;
  const ready = waitForJob<void>(worker, id, "INIT_READY");
  // Each worker needs its own copy; transferring would detach the original.
  const copy = key.slice(0);
  worker.postMessage({ id, type: "INIT_KEY", payload: { key: copy } }, [copy]);
  return ready;
}

/**
 * Derive the key once in the main thread, then share it with every worker.
 * Previously each worker ran PBKDF2 independently (3x the work).
 */
export async function initWorker(
  worker: Worker,
  password: string,
  salt: string,
  iterations = PBKDF2_ITERATIONS,
): Promise<void> {
  const key = await deriveRawKey(password, salt, iterations);
  await initWorkerWithKey(worker, key);
}

export async function initWorkerPool(
  pool: Worker[],
  password: string,
  salt: string,
  iterations = PBKDF2_ITERATIONS,
): Promise<void> {
  const key = await deriveRawKey(password, salt, iterations);
  await Promise.all(pool.map((worker) => initWorkerWithKey(worker, key)));
}

export async function encryptChunk(
  worker: Worker,
  chunk: ArrayBuffer,
  index: number,
  iv: string,
): Promise<ArrayBuffer> {
  const id = nextJobId++;
  const done = waitForJob<{ chunk: ArrayBuffer }>(
    worker,
    id,
    "CHUNK_ENCRYPTED",
  );
  worker.postMessage(
    { id, type: "ENCRYPT_CHUNK", payload: { chunk, index, iv } },
    [chunk],
  );
  return done.then((reply) => reply.chunk);
}

export async function decryptChunk(
  worker: Worker,
  chunk: ArrayBuffer,
  index: number,
  iv: string,
): Promise<ArrayBuffer> {
  const id = nextJobId++;
  const done = waitForJob<{ chunk: ArrayBuffer }>(
    worker,
    id,
    "CHUNK_DECRYPTED",
  );
  worker.postMessage(
    { id, type: "DECRYPT_CHUNK", payload: { chunk, index, iv } },
    [chunk],
  );
  return done.then((reply) => reply.chunk);
}

export function createWorkerPool(size: number): Worker[] {
  return Array.from({ length: Math.max(1, size) }, () =>
    createEncryptionWorker(),
  );
}

let poolCursor = 0;

export function encryptChunkPool(
  pool: Worker[],
  chunk: ArrayBuffer,
  index: number,
  iv: string,
): Promise<ArrayBuffer> {
  const worker = pool[poolCursor++ % pool.length];
  return encryptChunk(worker, chunk, index, iv);
}
