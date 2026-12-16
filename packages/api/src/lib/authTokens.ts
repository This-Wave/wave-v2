import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * Wave's own session tokens, replacing the Supabase JWTs.
 *
 * HS256 JWTs signed with `AUTH_JWT_SECRET`, built on node:crypto so there is no
 * new dependency to patch. Only HS256 is ever accepted: the header's `alg` is
 * checked rather than trusted, which closes the classic "alg: none" and
 * algorithm-swap forgeries.
 *
 * Two kinds of token, told apart by the `kind` claim so one can never stand in
 * for the other:
 *  - `access`: 15 minutes, carries `sid` (the `auth_sessions` row) and `role`.
 *    Revoking the row ends the session even before the token expires.
 *  - `signup`: 15 minutes, issued after a phone OTP for a number with no
 *    profile yet. It proves "this caller controls `phone`" and nothing else;
 *    only the complete-profile route accepts it.
 */

export const ACCESS_TTL_SECONDS = 15 * 60;
export const SIGNUP_TTL_SECONDS = 15 * 60;
const ISSUER = "wave";

export type AccessClaims = { kind: "access"; sub: string; sid: string; role: string; iat: number; exp: number };
/** `uid` is the id the new profile will get, fixed at OTP time so it never changes between steps. */
export type SignupClaims = { kind: "signup"; phone: string; uid: string; iat: number; exp: number };

const b64 = (input: Buffer | string) => Buffer.from(input).toString("base64url");

function sign(secret: string, payload: Record<string, unknown>): string {
  const header = b64(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const body = b64(JSON.stringify({ iss: ISSUER, ...payload }));
  const sig = createHmac("sha256", secret).update(`${header}.${body}`).digest("base64url");
  return `${header}.${body}.${sig}`;
}

function verify(secret: string, token: string, nowSeconds: number): Record<string, unknown> | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [header, body, sig] = parts as [string, string, string];
  try {
    const head = JSON.parse(Buffer.from(header, "base64url").toString("utf8")) as { alg?: unknown };
    if (head.alg !== "HS256") return null;
    const expected = createHmac("sha256", secret).update(`${header}.${body}`).digest();
    const given = Buffer.from(sig, "base64url");
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
    const claims = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as Record<string, unknown>;
    if (claims.iss !== ISSUER) return null;
    if (typeof claims.exp !== "number" || claims.exp <= nowSeconds) return null;
    return claims;
  } catch {
    return null;
  }
}

const now = () => Math.floor(Date.now() / 1000);

export function signAccessToken(
  secret: string,
  input: { sub: string; sid: string; role: string },
  ttl = ACCESS_TTL_SECONDS,
  at = now(),
): string {
  return sign(secret, { kind: "access", ...input, iat: at, exp: at + ttl });
}

export function verifyAccessToken(secret: string, token: string, at = now()): AccessClaims | null {
  const c = verify(secret, token, at);
  if (!c || c.kind !== "access") return null;
  if (typeof c.sub !== "string" || typeof c.sid !== "string" || typeof c.role !== "string") return null;
  return c as unknown as AccessClaims;
}

export function signSignupToken(
  secret: string,
  input: { phone: string; uid: string },
  ttl = SIGNUP_TTL_SECONDS,
  at = now(),
): string {
  return sign(secret, { kind: "signup", ...input, iat: at, exp: at + ttl });
}

export function verifySignupToken(secret: string, token: string, at = now()): SignupClaims | null {
  const c = verify(secret, token, at);
  if (!c || c.kind !== "signup" || typeof c.phone !== "string" || typeof c.uid !== "string") return null;
  return c as unknown as SignupClaims;
}

/** 256 random bits. Only `hashRefreshToken(token)` is stored, never the token. */
export function newRefreshToken(): string {
  return randomBytes(32).toString("base64url");
}

export function hashRefreshToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}
