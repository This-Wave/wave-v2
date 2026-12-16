import { z } from "zod";

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().default(4000),
  APP_URL: z.string().url().default("http://localhost:4000"),

  /** Comma-separated browser origins (admin URL, student web URL, localhost dev). Required in production. */
  CORS_ORIGINS: z.string().optional(),

  // Reverse proxies in front of the API whose X-Forwarded-For can be trusted.
  // Without it `request.ip` is the proxy's address, so every IP-keyed rate
  // limit (sign-in, registration) is shared by all users. Only set it when the
  // API is unreachable except through those proxies, or clients can spoof it.
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).default(0),

  DATABASE_URL: z.string().min(1, "DATABASE_URL is required (Neon.tech, never Supabase DB)"),

  SUPABASE_URL: z.string().url(),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1),
  SUPABASE_ANON_KEY: z.string().min(1),

  // Signs Wave's own session tokens (lib/authTokens.ts) and OTP hashes. Unset =
  // own auth is off and /v1/auth/otp|refresh|complete answer 404, so Supabase
  // stays the only sign-in. `openssl rand -hex 32`. Rotating it signs everyone out.
  AUTH_JWT_SECRET: z.string().min(32).optional(),

  // One phone number that signs in with a fixed code and gets no SMS, for app
  // store reviewers and testers. Both set or both unset. It only works with own
  // auth, never for a staff or dispatcher account. Anyone who learns the pair can
  // use that account, so keep it unimportant and unset it when not needed.
  AUTH_TEST_PHONE: z
    .string()
    .regex(/^\+[1-9]\d{8,14}$/)
    .or(z.literal("").transform(() => undefined))
    .optional(),
  AUTH_TEST_CODE: z
    .string()
    .regex(/^\d{6}$/)
    .or(z.literal("").transform(() => undefined))
    .optional(),

  // Where uploaded files live. `supabase` (default) keeps using Supabase
  // Storage, so nothing changes until this is flipped. `local` writes to
  // FILES_DIR (a Docker volume) and serves private files through short-lived
  // signed URLs from /v1/files. `local` needs FILES_SIGNING_SECRET (32+ chars).
  STORAGE_DRIVER: z.enum(["supabase", "local"]).default("supabase"),
  FILES_DIR: z.string().default("/data/files"),
  FILES_SIGNING_SECRET: z.string().optional(),
  /** Base URL baked into signed file links. Falls back to APP_URL. */
  FILES_PUBLIC_URL: z.string().url().optional(),

  // Paystack signs webhooks with an HMAC-SHA512 of this same secret key —
  // there is no separate webhook signing secret to configure.
  PAYSTACK_SECRET_KEY: z
    .string()
    .min(1)
    .refine((v) => v.startsWith("sk_"), "PAYSTACK_SECRET_KEY must be a Paystack secret key (sk_test_… or sk_live_…), not the public pk_… key"),

  // Moolre: Mobile Money (since 2026-11-20). Cards stay on Paystack above.
  // All optional so the API boots before the keys exist; MoMo checkout answers
  // "not set up yet" until USER, PUBLIC_KEY and ACCOUNT_NUMBER are all set.
  // PRIVATE_KEY is only for refunds (payouts). WEBHOOK_SECRET signs the
  // callback; without it the webhook is still safe, because every callback is
  // re-checked against Moolre's status API before anything is confirmed.
  // Sandbox: MOOLRE_BASE_URL=https://sandbox.moolre.com with sandbox keys.
  MOOLRE_BASE_URL: z.string().url().default("https://api.moolre.com"),
  MOOLRE_API_USER: z.string().optional(),
  MOOLRE_PUBLIC_KEY: z.string().optional(),
  MOOLRE_PRIVATE_KEY: z.string().optional(),
  MOOLRE_ACCOUNT_NUMBER: z.string().optional(),
  MOOLRE_WEBHOOK_SECRET: z.string().optional(),

  // Which provider takes each method. `MOMO_PROVIDER=paystack` puts Mobile
  // Money back on Paystack without a code change; `CARD_PAYMENTS=off` hides
  // cards entirely.
  MOMO_PROVIDER: z.enum(["moolre", "paystack"]).default("moolre"),
  CARD_PAYMENTS: z.enum(["paystack", "off"]).default("paystack"),

  // Misnamed for historical reasons: this signs nothing. Supabase Auth issues
  // and verifies every JWT Wave uses. This is the symmetric key that encrypts
  // the delivery-PIN ciphertext in `orders/pinCrypto.ts`, so the owner can
  // re-read their PIN in-app without us storing it in plaintext.
  //
  // Rotation is not free: existing `deliveryPinCiphertext` rows become
  // undecryptable. The bcrypt hash is unaffected, so PINs already texted still
  // work at the door — only in-app display breaks, and `resend-pin` reissues.
  JWT_SECRET: z.string().min(1),

  // Real phone OTP delivery: Supabase Auth generates/verifies the code, but
  // delegates the actual SMS send to this Fastify webhook via a "Send SMS
  // Hook" configured in the Supabase dashboard — which then calls mNotify.
  // Optional so the app still boots before this is configured.
  SMS_HOOK_SECRET: z.string().optional(),
  MNOTIFY_API_KEY: z.string().optional(),
  MNOTIFY_SENDER_ID: z.string().max(11).default("Wave"),

  // Live reports of what test accounts (`Profile.isTest`) do. Both unset = off.
  // The chat id comes from the bot's getUpdates after you message it once.
  TELEGRAM_BOT_TOKEN: z.string().optional(),
  TELEGRAM_CHAT_ID: z.string().optional(),

  // Web Push for the web app (home-screen installs). All three or it stays off.
  // Generate the pair once with `npx web-push generate-vapid-keys`; changing it
  // orphans every existing subscription. SUBJECT is a mailto: or https: contact
  // the push services can use to reach whoever runs the server.
  VAPID_PUBLIC_KEY: z.string().optional(),
  VAPID_PRIVATE_KEY: z.string().optional(),
  VAPID_SUBJECT: z.string().regex(/^(mailto:|https:)/).optional(),

  // Transactional email (Resend). Optional like mNotify: unset means every send
  // is a silent no-op, which is what keeps tests and local dev offline. The
  // from-address must be on a domain verified in the Resend dashboard.
  RESEND_API_KEY: z.string().optional(),
  RESEND_FROM: z.string().default("Wave <notifications@wave.app>"),

  /** Optional error monitoring — unset means Sentry stays disabled. */
  SENTRY_DSN: z.string().url().optional(),

  // Runs the abandoned-checkout sweep on an in-process timer (plugins/sweeper.ts).
  // Default on: an order that strands `payment_pending` forever is the failure
  // this closes, and it is worse than the sweep's cost. Set `false` only when
  // something external drives POST /v1/admin/payments/sweep-abandoned instead,
  // or the timer would duplicate that work for no benefit.
  SWEEP_ENABLED: z
    .enum(["true", "false"])
    .default("true")
    .transform((v) => v === "true"),
});

export type Env = z.infer<typeof envSchema>;

export function loadEnv(): Env {
  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) {
    console.error("Invalid environment configuration:", parsed.error.flatten().fieldErrors);
    throw new Error("Invalid environment configuration");
  }
  const env = parsed.data;
  if (Boolean(env.AUTH_TEST_PHONE) !== Boolean(env.AUTH_TEST_CODE)) {
    console.error("Invalid environment configuration: set both AUTH_TEST_PHONE and AUTH_TEST_CODE, or neither");
    throw new Error("Invalid environment configuration");
  }
  if (env.STORAGE_DRIVER === "local" && (env.FILES_SIGNING_SECRET ?? "").length < 32) {
    console.error("Invalid environment configuration: STORAGE_DRIVER=local needs FILES_SIGNING_SECRET of 32+ characters");
    throw new Error("Invalid environment configuration");
  }
  return env;
}
