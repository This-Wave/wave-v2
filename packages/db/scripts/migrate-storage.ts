/**
 * Copies every object out of Supabase Storage into a local folder laid out as
 * `<out>/<bucket>/<key>`, the layout `STORAGE_DRIVER=local` reads from
 * (`packages/api/src/lib/storage.ts`).
 *
 * Read-only against Supabase: it lists and downloads, never uploads or deletes,
 * so it is safe to run repeatedly. A file already present with the same byte
 * size is skipped, which is what makes the second run at cutover cheap.
 *
 * Usage (from a machine that has the service-role key):
 *   SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... \
 *     npx tsx packages/db/scripts/migrate-storage.ts --out ./files-export [--dry-run]
 *
 * Then copy the folder into the droplet volume and fix ownership, e.g.
 *   rsync -a files-export/ root@<droplet>:/tmp/files-import/
 *   docker run --rm -v wave_files:/data/files -v /tmp/files-import:/in alpine \
 *     sh -c 'cp -a /in/. /data/files/ && chown -R 1000:1000 /data/files'
 * (volume name is `<compose project>_files`; check `docker volume ls`).
 *
 * Exits non-zero if any object failed or a size did not match, so a half-copy
 * cannot be mistaken for a finished one.
 */
import { mkdirSync, statSync, writeFileSync, existsSync } from "node:fs";
import { dirname, resolve, sep } from "node:path";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

const BUCKETS = ["verifications", "audit-archive"];

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i === -1 ? undefined : process.argv[i + 1];
}

async function listAll(supabase: SupabaseClient, bucket: string, prefix = ""): Promise<string[]> {
  const keys: string[] = [];
  for (let offset = 0; ; offset += 100) {
    const { data, error } = await supabase.storage.from(bucket).list(prefix, { limit: 100, offset });
    if (error) throw new Error(`list ${bucket}/${prefix}: ${error.message}`);
    if (!data || data.length === 0) break;
    for (const entry of data) {
      const full = prefix ? `${prefix}/${entry.name}` : entry.name;
      // Folders come back without an id; files have one.
      if (entry.id) keys.push(full);
      else keys.push(...(await listAll(supabase, bucket, full)));
    }
    if (data.length < 100) break;
  }
  return keys;
}

async function main() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const out = arg("--out");
  const dryRun = process.argv.includes("--dry-run");
  if (!url || !key || !out) {
    console.error("Need SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY and --out <dir>");
    process.exit(2);
  }
  const root = resolve(out);
  const supabase = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });

  let copied = 0;
  let skipped = 0;
  let failed = 0;

  for (const bucket of BUCKETS) {
    let keys: string[];
    try {
      keys = await listAll(supabase, bucket);
    } catch (err) {
      console.error(String(err));
      failed++;
      continue;
    }
    console.log(`${bucket}: ${keys.length} object(s)`);

    for (const objectKey of keys) {
      const target = resolve(root, bucket, objectKey);
      if (!target.startsWith(root + sep) || objectKey.includes("..")) {
        console.error(`  refusing unsafe key ${objectKey}`);
        failed++;
        continue;
      }
      const { data, error } = await supabase.storage.from(bucket).download(objectKey);
      if (error || !data) {
        console.error(`  FAIL ${bucket}/${objectKey}: ${error?.message ?? "empty"}`);
        failed++;
        continue;
      }
      const bytes = Buffer.from(await data.arrayBuffer());
      if (existsSync(target) && statSync(target).size === bytes.byteLength) {
        skipped++;
        continue;
      }
      if (!dryRun) {
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, bytes);
        if (statSync(target).size !== bytes.byteLength) {
          console.error(`  SIZE MISMATCH ${bucket}/${objectKey}`);
          failed++;
          continue;
        }
      }
      copied++;
    }
  }

  console.log(`${dryRun ? "[dry run] would copy" : "copied"} ${copied}, already present ${skipped}, failed ${failed}`);
  if (failed > 0) process.exit(1);
}

void main();
