import type { ApiResponse } from "@/types";

// Same-origin in production and through the Vite proxy in development.
// No build-time secrets, no cross-origin CORS.
export const API_BASE = "/api";

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    credentials: "include",
    signal: init.signal ?? AbortSignal.timeout(30_000),
    headers: {
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...init.headers,
    },
  });

  let result: ApiResponse<T>;
  try {
    result = (await res.json()) as ApiResponse<T>;
  } catch {
    throw new Error(`Invalid server response (${res.status})`);
  }

  if (!res.ok || !result.success) {
    if (res.status === 401 && !path.startsWith("/auth/")) {
      globalThis.window?.dispatchEvent(new Event("neko:unauthorized"));
    }
    const error = new Error(result.error || `Request failed (${res.status})`);
    (error as Error & { status?: number }).status = res.status;
    throw error;
  }
  return result.data;
}

export const api = {
  get: <T>(path: string) => request<T>(path),
  post: <T>(path: string, body: unknown) =>
    request<T>(path, { method: "POST", body: JSON.stringify(body) }),
  patch: <T>(path: string, body: unknown) =>
    request<T>(path, { method: "PATCH", body: JSON.stringify(body) }),
  delete: <T>(path: string) => request<T>(path, { method: "DELETE" }),

  login: (key: string) =>
    request<{ authenticated: boolean; storage: string }>("/auth/login", {
      method: "POST",
      body: JSON.stringify({ key }),
    }),
  logout: () =>
    request<{ authenticated: boolean }>("/auth/logout", {
      method: "POST",
      body: JSON.stringify({}),
    }),
  me: () => request<{ authenticated: boolean; storage: string }>("/auth/me"),
};
