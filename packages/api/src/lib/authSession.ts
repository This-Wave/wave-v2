import type { FastifyInstance } from "fastify";
import { recordAudit } from "./audit";
import { hashRefreshToken, newRefreshToken, signAccessToken, ACCESS_TTL_SECONDS } from "./authTokens";

/**
 * Staff get a 1 hour access token so the admin console refreshes about as often
 * as it did under Supabase (every refresh re-renders its loaders). Revocation
 * does not depend on this number: every request also checks the session row.
 */
const ADMIN_ACCESS_TTL_SECONDS = 60 * 60;
const accessTtlFor = (role: string) => (role === "admin" ? ADMIN_ACCESS_TTL_SECONDS : ACCESS_TTL_SECONDS);

/**
 * Sessions for Wave's own auth: one `auth_sessions` row per signed-in device.
 *
 * The refresh token is random and stored only as a SHA-256, so a database leak
 * cannot be replayed. Customers stay signed in for 90 days, sliding on every
 * refresh; staff sessions are a fixed 12 hours with no extension, because an
 * admin console left open on a borrowed laptop is the risk worth paying for.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
export const CUSTOMER_REFRESH_TTL_MS = 90 * DAY_MS;
export const ADMIN_REFRESH_TTL_MS = 12 * 60 * 60 * 1000;

export interface SessionTokens {
  access_token: string;
  refresh_token: string;
  /** Unix seconds, matching what the Supabase client SDKs expose. */
  expires_at: number;
  session_id: string;
}

type SessionProfile = { id: string; role: string };

const ttlFor = (role: string) => (role === "admin" ? ADMIN_REFRESH_TTL_MS : CUSTOMER_REFRESH_TTL_MS);

export function requireAuthSecret(fastify: FastifyInstance): string {
  const secret = fastify.config.AUTH_JWT_SECRET;
  if (!secret) throw new Error("AUTH_JWT_SECRET is not set");
  return secret;
}

export async function createSession(
  fastify: FastifyInstance,
  profile: SessionProfile,
  meta: { userAgent?: string | undefined; signInMethod: string; ip?: string | null },
): Promise<SessionTokens> {
  const secret = requireAuthSecret(fastify);
  const refresh = newRefreshToken();
  const row = await fastify.prisma.authSession.create({
    data: {
      profileId: profile.id,
      refreshHash: hashRefreshToken(refresh),
      userAgent: meta.userAgent?.slice(0, 300) ?? null,
      expiresAt: new Date(Date.now() + ttlFor(profile.role)),
    },
  });
  // Recorded here, at the moment a session begins, which is the only time the
  // API sees a sign-in under its own auth (it used to infer it from a Supabase
  // JWT claim the first time it saw one).
  await recordAudit(fastify, {
    action: "auth.session_started",
    category: "auth",
    entityType: "session",
    entityId: row.id,
    actor: { id: profile.id, type: profile.role === "admin" ? "staff" : "user", role: profile.role },
    metadata: { signInMethod: meta.signInMethod, ip: meta.ip ?? null },
  });
  const iat = Math.floor(Date.now() / 1000);
  return {
    access_token: signAccessToken(secret, { sub: profile.id, sid: row.id, role: profile.role }, accessTtlFor(profile.role), iat),
    refresh_token: refresh,
    expires_at: iat + accessTtlFor(profile.role),
    session_id: row.id,
  };
}

/**
 * Swaps a refresh token for a fresh pair. The old token stops working at once;
 * `updateMany` on the old hash means two simultaneous refreshes cannot both win.
 * Returns null for anything unusable (unknown, revoked, expired, banned user).
 */
export async function rotateSession(
  fastify: FastifyInstance,
  refreshToken: string,
): Promise<SessionTokens | null> {
  const secret = requireAuthSecret(fastify);
  const oldHash = hashRefreshToken(refreshToken);
  const session = await fastify.prisma.authSession.findUnique({ where: { refreshHash: oldHash } });
  if (!session || session.revokedAt || session.expiresAt.getTime() <= Date.now()) return null;

  const profile = await fastify.prisma.profile.findUnique({
    where: { id: session.profileId },
    select: { id: true, role: true, isActive: true },
  });
  if (!profile || !profile.isActive) return null;

  const next = newRefreshToken();
  const now = new Date();
  const swapped = await fastify.prisma.authSession.updateMany({
    where: { id: session.id, refreshHash: oldHash, revokedAt: null },
    data: {
      refreshHash: hashRefreshToken(next),
      lastSeenAt: now,
      // Customers slide forward; staff keep the original hard deadline.
      ...(profile.role === "admin" ? {} : { expiresAt: new Date(now.getTime() + CUSTOMER_REFRESH_TTL_MS) }),
    },
  });
  if (swapped.count !== 1) return null;

  const iat = Math.floor(now.getTime() / 1000);
  return {
    access_token: signAccessToken(secret, { sub: profile.id, sid: session.id, role: profile.role }, accessTtlFor(profile.role), iat),
    refresh_token: next,
    expires_at: iat + accessTtlFor(profile.role),
    session_id: session.id,
  };
}

export async function revokeSession(fastify: FastifyInstance, sessionId: string): Promise<void> {
  await fastify.prisma.authSession.updateMany({
    where: { id: sessionId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
}
