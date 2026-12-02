const STORAGE_KEY = "neko-vault-key";
let memoryKey = "";

/**
 * The vault password doubles as the API password and the encryption key.
 * It lives only for this tab: sessionStorage survives reloads, not new tabs.
 */
export function getVaultKey(): string {
  if (memoryKey) return memoryKey;
  try {
    memoryKey = sessionStorage.getItem(STORAGE_KEY) ?? "";
  } catch {
    memoryKey = "";
  }
  return memoryKey;
}

export function setVaultKey(key: string): void {
  memoryKey = key;
  try {
    sessionStorage.setItem(STORAGE_KEY, key);
  } catch {
    // Private mode may block storage; the in-memory key still works.
  }
}

export function clearVaultKey(): void {
  memoryKey = "";
  try {
    sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // Ignore.
  }
}
