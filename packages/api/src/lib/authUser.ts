import type { FastifyInstance } from "fastify";
import type { User } from "@supabase/supabase-js";
import { createServerSupabaseClient } from "./supabaseServer";
import { verifyAccessToken, verifySignupToken } from "./authTokens";

/**
 * Resolves the Supabase auth user behind a bearer token, with no requirement
 * that a Wave `Profile` row exists yet.
 *
 * Deliberately separate from the `authenticate` decorator, which loads the
 * profile and 401s without one. The two places that need this — completing a
 * profile after a phone-OTP signup, and password registration — are precisely
 * the requests made *before* the profile exists, so `authenticate` cannot
 * serve them.
 *
 * Returns `null` on any failure; callers decide the status code, since
 * "no token" and "bad token" mean the same thing to a client but the copy
 * differs by route.
 */
export async function resolveSupabaseUser(
  fastify: FastifyInstance,
  authHeader: string | undefined,
): Promise<User | null> {
  if (!authHeader?.startsWith("Bearer ")) return null;

  const supabase = createServerSupabaseClient(
    fastify.config.SUPABASE_URL,
    fastify.config.SUPABASE_SERVICE_ROLE_KEY,
  );
  const token = authHeader.slice("Bearer ".length);
  const { data, error } = await supabase.auth.getUser(token);
  if (error || !data.user) return null;
  return data.user;
}

/**
 * True when the phone on a verified Supabase session is the same number the
 * request claims to be registering.
 *
 * Compared on digits only. Supabase stores `user.phone` without the leading
 * `+` (`233241234567`) while Wave passes E.164 (`+233241234567`), so a literal
 * `===` here would reject every legitimate caller — and the tempting "fix" of
 * dropping the check entirely is the hole this exists to close.
 */
export function phoneMatchesSession(sessionPhone: string | undefined, claimed: string): boolean {
  if (!sessionPhone) return false;
  const digits = (v: string) => v.replace(/\D/g, "");
  const a = digits(sessionPhone);
  const b = digits(claimed);
  return a.length > 0 && a === b;
}

/** Who a bearer token belongs to, whichever auth issued it. */
export type AuthIdentity = { id: string; phone: string | undefined; source: "own" | "supabase" };

/**
 * `resolveSupabaseUser`, but also understanding Wave's own tokens, so the
 * pre-profile routes (`POST /profiles`, `POST /auth/register`) work for users
 * signed in by either system while the move off Supabase is under way.
 *
 * Own tokens are tried first and only when `AUTH_JWT_SECRET` is set. A signup
 * token carries the id the new profile will get; an access token's `sub` is an
 * existing profile, whose phone is read from the database.
 */
export async function resolveAuthIdentity(
  fastify: FastifyInstance,
  authHeader: string | undefined,
): Promise<AuthIdentity | null> {
  if (!authHeader?.startsWith("Bearer ")) return null;
  const token = authHeader.slice("Bearer ".length);
  const secret = fastify.config.AUTH_JWT_SECRET;

  if (secret) {
    const signup = verifySignupToken(secret, token);
    if (signup) return { id: signup.uid, phone: signup.phone, source: "own" };

    const access = verifyAccessToken(secret, token);
    if (access) {
      const session = await fastify.prisma.authSession.findUnique({
        where: { id: access.sid },
        select: { profileId: true, revokedAt: true, expiresAt: true },
      });
      if (!session || session.revokedAt || session.profileId !== access.sub || session.expiresAt.getTime() <= Date.now()) {
        return null;
      }
      const profile = await fastify.prisma.profile.findUnique({ where: { id: access.sub }, select: { phone: true } });
      return { id: access.sub, phone: profile?.phone, source: "own" };
    }
  }

  const user = await resolveSupabaseUser(fastify, authHeader);
  return user ? { id: user.id, phone: user.phone, source: "supabase" } : null;
}
