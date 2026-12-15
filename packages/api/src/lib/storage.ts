import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Env } from "../config/env";
import { createServerSupabaseClient } from "./supabaseServer";

/**
 * Object storage behind one small interface, so the app stops talking to
 * Supabase Storage directly.
 *
 * Two drivers, chosen by `STORAGE_DRIVER`:
 *  - `supabase` (default): exactly what the app did before. Nothing changes
 *    until the owner flips the switch.
 *  - `local`: files on a Docker volume (`FILES_DIR`), read back through
 *    short-lived HMAC-signed URLs served by `modules/files/routes.ts`.
 *
 * Every method reports failure as `error: string | null` instead of throwing,
 * matching the Supabase client the callers were written against, so the
 * "never delete before the copy is verified" logic in the audit archive keeps
 * its shape.
 */

export type StorageConfig = Pick<Env, "SUPABASE_URL" | "SUPABASE_SERVICE_ROLE_KEY"> &
  Partial<Pick<Env, "STORAGE_DRIVER" | "FILES_DIR" | "FILES_SIGNING_SECRET" | "FILES_PUBLIC_URL" | "APP_URL">>;

export interface ObjectStore {
  put(bucket: string, key: string, body: Buffer, contentType: string): Promise<{ error: string | null }>;
  read(bucket: string, key: string): Promise<{ data: Buffer | null; error: string | null }>;
  /** Map of key -> URL for every key that could be signed. Missing keys are simply absent. */
  signedUrls(
    bucket: string,
    keys: string[],
    ttlSeconds: number,
  ): Promise<{ urls: Map<string, string>; error: string | null }>;
  remove(bucket: string, keys: string[]): Promise<{ error: string | null }>;
}

// ---------------------------------------------------------------- local paths

const BUCKET_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;

/**
 * Resolves `<base>/<bucket>/<key>` and refuses anything that escapes `<base>`.
 * Keys come from rider-controlled upload paths and from URLs, so traversal is
 * checked here, in the one place every local read and write goes through.
 */
export function resolveObjectPath(base: string, bucket: string, key: string): string | null {
  if (!BUCKET_RE.test(bucket)) return null;
  if (!key || key.includes("\0") || key.includes("\\") || key.startsWith("/")) return null;
  const segments = key.split("/");
  if (segments.some((s) => s === "" || s === "." || s === "..")) return null;
  const root = path.resolve(base);
  const resolved = path.resolve(root, bucket, ...segments);
  return resolved.startsWith(root + path.sep) ? resolved : null;
}

// ------------------------------------------------------------ signed file URLs

function signingPayload(bucket: string, key: string, exp: number): string {
  return `${bucket}\n${key}\n${exp}`;
}

export function signFileToken(secret: string, bucket: string, key: string, exp: number): string {
  return createHmac("sha256", secret).update(signingPayload(bucket, key, exp)).digest("hex");
}

/** True only for an unexpired URL whose signature matches this exact bucket, key and expiry. */
export function verifyFileToken(
  secret: string,
  bucket: string,
  key: string,
  exp: number,
  sig: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): boolean {
  if (!Number.isFinite(exp) || exp < nowSeconds) return false;
  const expected = Buffer.from(signFileToken(secret, bucket, key, exp), "hex");
  let given: Buffer;
  try {
    given = Buffer.from(sig, "hex");
  } catch {
    return false;
  }
  return given.length === expected.length && timingSafeEqual(given, expected);
}

// --------------------------------------------------------------- local driver

function createLocalStore(config: StorageConfig): ObjectStore {
  const base = config.FILES_DIR ?? "/data/files";
  const secret = config.FILES_SIGNING_SECRET;
  const publicUrl = (config.FILES_PUBLIC_URL ?? config.APP_URL ?? "http://localhost:4000").replace(/\/+$/, "");

  return {
    async put(bucket, key, body) {
      const target = resolveObjectPath(base, bucket, key);
      if (!target) return { error: "invalid object path" };
      try {
        await mkdir(path.dirname(target), { recursive: true });
        // Write then rename, so a reader never sees half a file and a crash
        // mid-write leaves the previous version in place.
        const tmp = `${target}.${randomUUID()}.tmp`;
        await writeFile(tmp, body);
        await rename(tmp, target);
        return { error: null };
      } catch (err) {
        return { error: err instanceof Error ? err.message : "write failed" };
      }
    },

    async read(bucket, key) {
      const target = resolveObjectPath(base, bucket, key);
      if (!target) return { data: null, error: "invalid object path" };
      try {
        return { data: await readFile(target), error: null };
      } catch (err) {
        return { data: null, error: err instanceof Error ? err.message : "read failed" };
      }
    },

    async signedUrls(bucket, keys, ttlSeconds) {
      const urls = new Map<string, string>();
      if (!secret) return { urls, error: "FILES_SIGNING_SECRET is not set" };
      const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
      for (const key of keys) {
        if (!resolveObjectPath(base, bucket, key)) continue;
        const sig = signFileToken(secret, bucket, key, exp);
        const encoded = key.split("/").map(encodeURIComponent).join("/");
        urls.set(key, `${publicUrl}/v1/files/${bucket}/${encoded}?exp=${exp}&sig=${sig}`);
      }
      return { urls, error: null };
    },

    async remove(bucket, keys) {
      try {
        for (const key of keys) {
          const target = resolveObjectPath(base, bucket, key);
          if (target) await rm(target, { force: true });
        }
        return { error: null };
      } catch (err) {
        return { error: err instanceof Error ? err.message : "remove failed" };
      }
    },
  };
}

// ------------------------------------------------------------ supabase driver

function createSupabaseStore(config: StorageConfig): ObjectStore {
  const client = () => createServerSupabaseClient(config.SUPABASE_URL, config.SUPABASE_SERVICE_ROLE_KEY);

  return {
    async put(bucket, key, body, contentType) {
      const { error } = await client().storage.from(bucket).upload(key, body, { contentType, upsert: true });
      return { error: error ? error.message : null };
    },

    async read(bucket, key) {
      const { data, error } = await client().storage.from(bucket).download(key);
      if (error || !data) return { data: null, error: error?.message ?? "empty download" };
      return { data: Buffer.from(await data.arrayBuffer()), error: null };
    },

    async signedUrls(bucket, keys, ttlSeconds) {
      const urls = new Map<string, string>();
      const { data, error } = await client().storage.from(bucket).createSignedUrls(keys, ttlSeconds);
      if (error) return { urls, error: error.message };
      for (const entry of data ?? []) {
        if (entry.path && entry.signedUrl && !entry.error) urls.set(entry.path, entry.signedUrl);
      }
      return { urls, error: null };
    },

    async remove(bucket, keys) {
      const { error } = await client().storage.from(bucket).remove(keys);
      return { error: error ? error.message : null };
    },
  };
}

export function getObjectStore(config: StorageConfig): ObjectStore {
  return config.STORAGE_DRIVER === "local" ? createLocalStore(config) : createSupabaseStore(config);
}
