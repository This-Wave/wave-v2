import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import Fastify from "fastify";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { getObjectStore, resolveObjectPath, signFileToken, verifyFileToken } from "../../../lib/storage";
import { fileRoutes } from "../routes";

const SECRET = "x".repeat(40);
let dir: string;

beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "wave-files-"));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

const config = () => ({
  SUPABASE_URL: "https://unused.supabase.co",
  SUPABASE_SERVICE_ROLE_KEY: "unused",
  STORAGE_DRIVER: "local" as const,
  FILES_DIR: dir,
  FILES_SIGNING_SECRET: SECRET,
  APP_URL: "http://api.test",
});

describe("resolveObjectPath", () => {
  test("keeps normal keys inside the base", () => {
    expect(resolveObjectPath("/data", "verifications", "rider/id-1.jpeg")).toBe(
      path.resolve("/data", "verifications", "rider", "id-1.jpeg"),
    );
  });

  test.each(["../x", "a/../../x", "/abs", "a//b", "a\\b", "", "a/./b", "a\0b"])("rejects key %j", (key) => {
    expect(resolveObjectPath("/data", "verifications", key)).toBeNull();
  });

  test.each(["..", "a/b", "A", ""])("rejects bucket %j", (bucket) => {
    expect(resolveObjectPath("/data", bucket, "k")).toBeNull();
  });
});

describe("signed tokens", () => {
  const exp = 2_000_000_000;
  test("verifies the exact bucket, key and expiry it signed", () => {
    const sig = signFileToken(SECRET, "verifications", "r/a.jpeg", exp);
    expect(verifyFileToken(SECRET, "verifications", "r/a.jpeg", exp, sig, exp - 10)).toBe(true);
  });
  test("rejects a changed key, bucket, expiry or secret", () => {
    const sig = signFileToken(SECRET, "verifications", "r/a.jpeg", exp);
    expect(verifyFileToken(SECRET, "verifications", "r/b.jpeg", exp, sig, exp - 10)).toBe(false);
    expect(verifyFileToken(SECRET, "other", "r/a.jpeg", exp, sig, exp - 10)).toBe(false);
    expect(verifyFileToken(SECRET, "verifications", "r/a.jpeg", exp + 1, sig, exp - 10)).toBe(false);
    expect(verifyFileToken("y".repeat(40), "verifications", "r/a.jpeg", exp, sig, exp - 10)).toBe(false);
  });
  test("rejects an expired link and garbage signatures", () => {
    const sig = signFileToken(SECRET, "verifications", "r/a.jpeg", exp);
    expect(verifyFileToken(SECRET, "verifications", "r/a.jpeg", exp, sig, exp + 1)).toBe(false);
    expect(verifyFileToken(SECRET, "verifications", "r/a.jpeg", exp, "zz", exp - 10)).toBe(false);
    expect(verifyFileToken(SECRET, "verifications", "r/a.jpeg", exp, "", exp - 10)).toBe(false);
  });
});

describe("local driver", () => {
  test("put, read back, overwrite, remove", async () => {
    const store = getObjectStore(config());
    expect((await store.put("verifications", "r1/id.jpeg", Buffer.from("one"), "image/jpeg")).error).toBeNull();
    expect((await store.read("verifications", "r1/id.jpeg")).data?.toString()).toBe("one");
    await store.put("verifications", "r1/id.jpeg", Buffer.from("two"), "image/jpeg");
    expect((await store.read("verifications", "r1/id.jpeg")).data?.toString()).toBe("two");
    expect((await store.remove("verifications", ["r1/id.jpeg", "r1/missing.jpeg"])).error).toBeNull();
    expect((await store.read("verifications", "r1/id.jpeg")).data).toBeNull();
  });

  test("refuses to write outside the base", async () => {
    const store = getObjectStore(config());
    expect((await store.put("verifications", "../escape.txt", Buffer.from("x"), "text/plain")).error).toBe(
      "invalid object path",
    );
  });

  test("signs only valid keys", async () => {
    const store = getObjectStore(config());
    const { urls } = await store.signedUrls("verifications", ["r1/id.jpeg", "../bad"], 60);
    expect([...urls.keys()]).toEqual(["r1/id.jpeg"]);
    expect(urls.get("r1/id.jpeg")).toMatch(/^http:\/\/api\.test\/v1\/files\/verifications\/r1\/id\.jpeg\?exp=\d+&sig=[0-9a-f]{64}$/);
  });
});

describe("GET /v1/files", () => {
  async function app(overrides: Record<string, unknown> = {}) {
    const f = Fastify();
    f.decorate("config", { ...config(), ...overrides } as never);
    await f.register(fileRoutes, { prefix: "/v1" });
    return f;
  }

  test("serves a file for a fresh signed link and rejects tampering", async () => {
    const store = getObjectStore(config());
    await store.put("verifications", "r2/selfie.png", Buffer.from("PNGDATA"), "image/png");
    const { urls } = await store.signedUrls("verifications", ["r2/selfie.png"], 60);
    const url = new URL(urls.get("r2/selfie.png")!);
    const f = await app();

    const ok = await f.inject({ method: "GET", url: url.pathname + url.search });
    expect(ok.statusCode).toBe(200);
    expect(ok.body).toBe("PNGDATA");
    expect(ok.headers["content-type"]).toBe("image/png");
    expect(ok.headers["cross-origin-resource-policy"]).toBe("cross-origin");

    const wrongKey = await f.inject({ method: "GET", url: "/v1/files/verifications/r2/other.png" + url.search });
    expect(wrongKey.statusCode).toBe(403);

    const noSig = await f.inject({ method: "GET", url: url.pathname });
    expect(noSig.statusCode).toBe(403);
  });

  test("only the verifications bucket is servable", async () => {
    const f = await app();
    const exp = Math.floor(Date.now() / 1000) + 60;
    const sig = signFileToken(SECRET, "audit-archive", "x.gz", exp);
    const res = await f.inject({ method: "GET", url: `/v1/files/audit-archive/x.gz?exp=${exp}&sig=${sig}` });
    expect(res.statusCode).toBe(404);
  });

  test("404s entirely when the driver is not local", async () => {
    const f = await app({ STORAGE_DRIVER: "supabase" });
    const res = await f.inject({ method: "GET", url: "/v1/files/verifications/a.png?exp=1&sig=00" });
    expect(res.statusCode).toBe(404);
  });
});
