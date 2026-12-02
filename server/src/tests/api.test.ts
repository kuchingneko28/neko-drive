import { describe, expect, test } from "bun:test";
import { app } from "../app";
import db from "../db";

const AUTH = {
  Authorization: "test-key",
  "Content-Type": "application/json",
} as Record<string, string>;

const request = (path: string, init?: RequestInit) => app.request(path, init);

function uniqueId(label: string) {
  return `${label}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

async function createActiveFile(name = "test.txt", body = "Hello World!") {
  const id = uniqueId("file");
  const init = await request("/api/upload/file/init", {
    method: "POST",
    headers: AUTH,
    body: JSON.stringify({
      id,
      name,
      size: body.length,
      type: "text/plain",
      iv: "0123456789abcdef0123456789abcdef",
      salt: "abcdef0123456789abcdef0123456789",
    }),
  });
  expect(init.status).toBe(200);

  const chunk = await request(`/api/upload/file/${id}/chunk`, {
    method: "POST",
    headers: {
      ...AUTH,
      "Content-Type": "application/octet-stream",
      "X-Chunk-Number": "1",
    },
    body,
  });
  expect(chunk.status).toBe(200);

  const finalize = await request(
    `/api/upload/file/${id}/finalize?skip_backup=true`,
    { method: "POST", headers: AUTH },
  );
  expect(finalize.status).toBe(200);
  return id;
}

describe("auth", () => {
  test("unauthenticated API calls are rejected", async () => {
    const res = await request("/api/files");
    expect(res.status).toBe(401);
  });

  test("sets basic security headers", async () => {
    const res = await request("/api/files", { headers: AUTH });
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  test("bad password is rejected", async () => {
    const res = await request("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key: "wrong" }),
    });
    expect(res.status).toBe(401);
  });

  test("good password creates a session cookie", async () => {
    const res = await request("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key: "test-key" }),
    });
    expect(res.status).toBe(200);
    const cookie = res.headers.get("set-cookie");
    expect(cookie).toContain("neko_session=");

    const me = await request("/api/auth/me", {
      headers: { Cookie: cookie!.split(";")[0] },
    });
    const json = (await me.json()) as { data: { authenticated: boolean } };
    expect(json.data.authenticated).toBe(true);
  });
});

describe("uploads", () => {
  test("init -> chunk -> finalize", async () => {
    const id = await createActiveFile();
    const details = await request(`/api/files/${id}`, { headers: AUTH });
    expect(details.status).toBe(200);
    const json = (await details.json()) as {
      data: { name: string; chunks: unknown[] };
    };
    expect(json.data.chunks.length).toBe(1);
  });

  test("finalize rejects an incomplete upload", async () => {
    const id = uniqueId("incomplete");
    await request("/api/upload/file/init", {
      method: "POST",
      headers: AUTH,
      body: JSON.stringify({ id, name: "empty.bin", size: 10 }),
    });
    const res = await request(`/api/upload/file/${id}/finalize`, {
      method: "POST",
      headers: AUTH,
    });
    expect(res.status).toBe(409);
  });

  test("init rejects a non-16-byte IV", async () => {
    const id = uniqueId("bad-iv");
    const res = await request("/api/upload/file/init", {
      method: "POST",
      headers: AUTH,
      body: JSON.stringify({
        id,
        name: "bad.bin",
        size: 5,
        iv: "ab".repeat(12),
        salt: "cd".repeat(16),
      }),
    });
    expect(res.status).toBe(400);
  });

  test("re-initializing the same pending upload keeps its chunks", async () => {
    const id = uniqueId("resume");
    const body = {
      id,
      name: "resume.bin",
      size: 5,
      type: "application/octet-stream",
      iv: null,
      salt: null,
      kdfIterations: 100_000,
    };

    const first = await request("/api/upload/file/init", {
      method: "POST",
      headers: AUTH,
      body: JSON.stringify(body),
    });
    expect(first.status).toBe(200);

    await request(`/api/upload/file/${id}/chunk`, {
      method: "POST",
      headers: {
        ...AUTH,
        "Content-Type": "application/octet-stream",
        "X-Chunk-Number": "1",
      },
      body: "hello",
    });

    const second = await request("/api/upload/file/init", {
      method: "POST",
      headers: AUTH,
      body: JSON.stringify(body),
    });
    expect(second.status).toBe(200);

    const chunks = db
      .prepare("SELECT COUNT(*) as count FROM chunks WHERE file_id = ?")
      .get(id) as { count: number };
    expect(chunks.count).toBe(1);
  });
});

describe("files", () => {
  test("list, search, stats", async () => {
    await createActiveFile("searchable-report.txt");

    const list = await request("/api/files?limit=10&offset=0", {
      headers: AUTH,
    });
    expect(list.status).toBe(200);

    const search = await request("/api/files/search?q=searchable", {
      headers: AUTH,
    });
    expect(search.status).toBe(200);
    const searchJson = (await search.json()) as { data: { total: number } };
    expect(searchJson.data.total).toBeGreaterThan(0);

    const stats = await request("/api/system/stats", { headers: AUTH });
    expect(stats.status).toBe(200);
  });

  test("streams ranges and honors inline previews", async () => {
    const id = await createActiveFile("range.txt", "hello-world");

    const res = await request(`/api/stream/file/${id}?inline=true`, {
      headers: { ...AUTH, Range: "bytes=0-4" },
    });

    expect(res.status).toBe(206);
    expect(res.headers.get("content-range")).toBe("bytes 0-4/11");
    expect(res.headers.get("content-disposition")).toContain("inline");
    expect(await res.text()).toBe("hello");
  });

  test("rename updates FTS and returns the new name", async () => {
    const id = await createActiveFile("old-name.txt");
    const rename = await request(`/api/files/${id}`, {
      method: "PATCH",
      headers: AUTH,
      body: JSON.stringify({ name: "new-name.txt" }),
    });
    expect(rename.status).toBe(200);

    const search = await request("/api/files/search?q=new-name", {
      headers: AUTH,
    });
    const json = (await search.json()) as {
      data: { items: { name: string }[] };
    };
    expect(json.data.items.some((item) => item.name === "new-name.txt")).toBe(
      true,
    );
  });

  test("permanent delete cascades chunk rows", async () => {
    const id = await createActiveFile("cascade.txt");
    const before = db
      .prepare("SELECT COUNT(*) as count FROM chunks WHERE file_id = ?")
      .get(id) as { count: number };
    expect(before.count).toBe(1);

    // First delete → trash, a second plain delete must not be permanent.
    await request(`/api/files/${id}`, { method: "DELETE", headers: AUTH });
    const blocked = await request(`/api/files/${id}`, {
      method: "DELETE",
      headers: AUTH,
    });
    expect(blocked.status).toBe(409);

    const permanent = await request(`/api/files/${id}?permanent=true`, {
      method: "DELETE",
      headers: AUTH,
    });
    expect(permanent.status).toBe(200);

    const after = db
      .prepare("SELECT COUNT(*) as count FROM chunks WHERE file_id = ?")
      .get(id) as { count: number };
    expect(after.count).toBe(0);
  });
});
