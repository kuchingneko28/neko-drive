/**
 * Encryption worker. The key is derived once in the main thread and imported
 * here; this worker only does the per-chunk AES-GCM work.
 */
import { chunkIv } from "@/lib/iv";

let cryptoKey: CryptoKey | null = null;
// Worker global, typed as Worker so transfer lists typecheck under the DOM lib.
const worker = self as unknown as Worker;

interface Request {
  id: number;
  type: "INIT_KEY" | "ENCRYPT_CHUNK" | "DECRYPT_CHUNK";
  payload: {
    key?: ArrayBuffer;
    chunk?: ArrayBuffer;
    index?: number;
    iv?: string;
  };
}

self.onmessage = async (event: MessageEvent<Request>) => {
  const { id, type, payload } = event.data;

  try {
    if (type === "INIT_KEY") {
      if (!payload.key) throw new Error("Missing key");
      cryptoKey = await self.crypto.subtle.importKey(
        "raw",
        payload.key,
        { name: "AES-GCM" },
        false,
        ["encrypt", "decrypt"],
      );
      worker.postMessage({ id, type: "INIT_READY" });
      return;
    }

    if (!cryptoKey) throw new Error("Worker not initialized");
    if (!payload.chunk || payload.index === undefined || !payload.iv) {
      throw new Error("Invalid chunk payload");
    }

    const iv = chunkIv(payload.iv, payload.index);

    if (type === "DECRYPT_CHUNK") {
      const decrypted = await self.crypto.subtle.decrypt(
        { name: "AES-GCM", iv },
        cryptoKey,
        payload.chunk,
      );
      worker.postMessage(
        { id, type: "CHUNK_DECRYPTED", payload: { chunk: decrypted } },
        [decrypted],
      );
      return;
    }

    if (type === "ENCRYPT_CHUNK") {
      const encrypted = await self.crypto.subtle.encrypt(
        { name: "AES-GCM", iv },
        cryptoKey,
        payload.chunk,
      );
      worker.postMessage(
        { id, type: "CHUNK_ENCRYPTED", payload: { chunk: encrypted } },
        [encrypted],
      );
      return;
    }

    throw new Error(`Unknown message type: ${type}`);
  } catch (error) {
    worker.postMessage({
      id,
      type: "ERROR",
      error: error instanceof Error ? error.message : String(error),
    });
  }
};
