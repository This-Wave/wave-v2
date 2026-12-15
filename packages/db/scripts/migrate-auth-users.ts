/**
 * Copies existing password hashes from Supabase Auth into `profiles.password_hash`,
 * so people with a password can sign in under Wave's own auth without resetting it.
 *
 * Why this is possible: Supabase stores bcrypt hashes (`$2a$` / `$2b$`) and
 * `profiles.id` already equals the Supabase user id, so the rows line up
 * one-to-one and the hashes verify as they are with `bcrypt.compare`.
 *
 * Read-only against Supabase. Writes only `password_hash` (and `phone_verified_at`
 * when Supabase had confirmed the phone), only on profiles that have none yet, so
 * running it twice is harmless and never overwrites a password set under own auth.
 * Dry run by default; pass --apply to write.
 *
 * Run it yourself so no hash passes through a chat or a log:
 *   SUPABASE_DB_URL='postgresql://postgres:...@db.<ref>.supabase.co:5432/postgres' \
 *   DATABASE_URL='<wave database url>' \
 *     npx tsx packages/db/scripts/migrate-auth-users.ts [--apply]
 *
 * Prints counts and user ids only, never hashes.
 */
import { PrismaClient } from "@prisma/client";

type AuthRow = { id: string; encrypted_password: string | null; phone_confirmed_at: Date | null };

async function main() {
  const supabaseUrl = process.env.SUPABASE_DB_URL;
  if (!supabaseUrl || !process.env.DATABASE_URL) {
    console.error("Need SUPABASE_DB_URL and DATABASE_URL");
    process.exit(2);
  }
  const apply = process.argv.includes("--apply");

  const supabase = new PrismaClient({ datasources: { db: { url: supabaseUrl } } });
  const wave = new PrismaClient();

  try {
    const rows = await supabase.$queryRaw<AuthRow[]>`
      SELECT id::text AS id, encrypted_password, phone_confirmed_at FROM auth.users`;

    let copied = 0;
    let noPassword = 0;
    let notBcrypt = 0;
    let noProfile = 0;
    let alreadySet = 0;

    for (const row of rows) {
      const hash = row.encrypted_password;
      if (!hash) {
        noPassword++;
        continue;
      }
      if (!/^\$2[aby]\$/.test(hash)) {
        notBcrypt++;
        console.warn(`  not bcrypt, skipped: ${row.id}`);
        continue;
      }
      const profile = await wave.profile.findUnique({
        where: { id: row.id },
        select: { passwordHash: true, phoneVerifiedAt: true },
      });
      if (!profile) {
        noProfile++;
        continue;
      }
      if (profile.passwordHash) {
        alreadySet++;
        continue;
      }
      if (apply) {
        await wave.profile.update({
          where: { id: row.id },
          data: {
            passwordHash: hash,
            ...(profile.phoneVerifiedAt || !row.phone_confirmed_at ? {} : { phoneVerifiedAt: row.phone_confirmed_at }),
          },
        });
      }
      copied++;
    }

    console.log(
      `${apply ? "copied" : "[dry run] would copy"} ${copied}; ` +
        `no password ${noPassword}, not bcrypt ${notBcrypt}, no profile ${noProfile}, already set ${alreadySet} ` +
        `(of ${rows.length} Supabase users)`,
    );
    if (notBcrypt > 0) process.exitCode = 1;
  } finally {
    await supabase.$disconnect();
    await wave.$disconnect();
  }
}

void main();
