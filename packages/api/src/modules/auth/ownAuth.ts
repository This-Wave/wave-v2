import { randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import rateLimit from "@fastify/rate-limit";
import bcrypt from "bcrypt";
import { z } from "zod";
import { completeProfileSchema, loginSchema } from "@wave/shared";
import { verifyAccessToken, verifySignupToken, signSignupToken } from "../../lib/authTokens";
import { createSession, revokeSession, rotateSession } from "../../lib/authSession";
import {
  OTP_MAX_ATTEMPTS,
  OTP_MAX_REQUESTS,
  OTP_REQUEST_WINDOW_SECONDS,
  OTP_TTL_SECONDS,
  generateOtpCode,
  hashOtp,
  otpMatches,
  otpUnusableReason,
} from "../../lib/otp";
import { SmsSendError, sendOtpSms } from "../../lib/sms";
import { captureSmsError } from "../../lib/sentry";
import { announceSignup } from "../notifications/teamAlerts";
import {
  LOGIN_RATE_LIMIT,
  OTP_REQUEST_RATE_LIMIT,
  OTP_VERIFY_RATE_LIMIT,
  REFRESH_RATE_LIMIT,
} from "../../plugins/rateLimit";

/**
 * Wave's own sign-in, the replacement for Supabase Auth.
 *
 * Everything here (except GET /config) answers 404 until `AUTH_JWT_SECRET` is set, so deploying this
 * changes nothing on its own. Responses deliberately never say whether a phone
 * number already has an account, and a wrong, expired, used or locked code all
 * look the same to the caller (the one exception is the 429s, which are about
 * volume, not about any one account).
 *
 *   POST /otp/request     phone                      -> 204, sends an SMS (none to AUTH_TEST_PHONE)
 *   POST /otp/verify      phone, code                -> tokens, or a signup token
 *   POST /complete        signup token + profile     -> profile + tokens
 *   POST /refresh         refresh_token              -> new tokens
 *   POST /logout          bearer                     -> 204
 *   POST /password-login  phone, password            -> tokens
 */

const phoneSchema = z.string().regex(/^\+[1-9]\d{8,14}$/, "Use international format, e.g. +233241234567");
const otpRequestSchema = z.object({ phone: phoneSchema });
const otpVerifySchema = z.object({ phone: phoneSchema, code: z.string().regex(/^\d{6}$/) });
const refreshSchema = z.object({ refresh_token: z.string().min(20).max(200) });
const completeSchema = z.intersection(completeProfileSchema, z.object({ password: z.string().min(8).max(200).optional() }));

// A real hash to compare against when the phone is unknown, so a missing
// account takes as long to refuse as a wrong password does.
const DUMMY_HASH = "$2b$10$CwTycUXWue0Thq9StjUM0uJ8.bFvz7T6oGq1m9S0xv1y8m2uQm3yC";

// The only roles the fixed-code test number may sign in as.
const TEST_ACCOUNT_ROLES = ["student", "rider", "shop_owner"];

const CODE_INVALID = { error: "That code is invalid or has expired" };

export async function ownAuthRoutes(fastify: FastifyInstance) {
  // The one route that is always there: clients ask it which sign-in to use, so
  // turning own auth on needs a config change on the server and no app rebuild.
  fastify.get("/config", async () => ({ ownAuth: Boolean(fastify.config.AUTH_JWT_SECRET) }));
  // The rest sit in their own context so the 404 guard below never covers /config.
  await fastify.register(guardedOwnAuthRoutes);
}

async function guardedOwnAuthRoutes(fastify: FastifyInstance) {
  const secret = () => fastify.config.AUTH_JWT_SECRET;

  const isTestPhone = (phone: string) => phone === fastify.config.AUTH_TEST_PHONE;

  // 404 while the feature is off: indistinguishable from a route that is not there.
  fastify.addHook("preHandler", async (request, reply) => {
    if (!secret()) return reply.code(404).send({ error: "Not found" });
  });

  async function issueSession(
    request: FastifyRequest,
    profile: { id: string; role: string },
    signInMethod: string,
  ) {
    return createSession(fastify, profile, {
      userAgent: request.headers["user-agent"],
      signInMethod,
      ip: request.ip,
    });
  }

  // -------------------------------------------------------------- otp/request
  await fastify.register(async (scoped) => {
    await scoped.register(rateLimit, OTP_REQUEST_RATE_LIMIT);
    scoped.post("/otp/request", async (request, reply) => {
      const parsed = otpRequestSchema.safeParse(request.body);
      if (!parsed.success) return reply.code(400).send({ error: "Invalid phone number" });
      const { phone } = parsed.data;

      // The test number gets no SMS; its code is the configured one. Everything
      // after this (expiry, attempt cap, single use, request cap) is unchanged.
      const testCode = isTestPhone(phone) ? fastify.config.AUTH_TEST_CODE : undefined;
      const apiKey = fastify.config.MNOTIFY_API_KEY;
      if (!apiKey && !testCode) {
        request.log.error("OTP requested but MNOTIFY_API_KEY is not configured");
        return reply.code(500).send({ error: "SMS is not configured" });
      }

      // Per-number cap, on top of the per-IP one: this is what stops someone
      // running up the SMS bill against a single victim from many addresses.
      const since = new Date(Date.now() - OTP_REQUEST_WINDOW_SECONDS * 1000);
      const recent = await fastify.prisma.authOtp.count({ where: { phone, createdAt: { gte: since } } });
      if (recent >= OTP_MAX_REQUESTS) {
        return reply.code(429).send({ error: "Too many codes requested. Try again in a few minutes." });
      }

      const code = testCode ?? generateOtpCode();
      const row = await fastify.prisma.authOtp.create({
        data: {
          phone,
          codeHash: hashOtp(secret()!, phone, code),
          expiresAt: new Date(Date.now() + OTP_TTL_SECONDS * 1000),
          ip: request.ip,
        },
      });

      if (testCode) return reply.code(204).send();

      try {
        await sendOtpSms({ apiKey: apiKey!, senderId: fastify.config.MNOTIFY_SENDER_ID, phone, otp: code });
      } catch (err) {
        // Burn the unsent code so it cannot be guessed against, and never log
        // the raw error: its request body is the SMS, which holds the code.
        await fastify.prisma.authOtp.update({ where: { id: row.id }, data: { consumedAt: new Date() } });
        request.log.error({ detail: err instanceof SmsSendError ? err.message : "unknown SMS failure" }, "OTP SMS failed");
        captureSmsError(err, { phase: "own_otp_request" });
        return reply.code(502).send({ error: "We could not send the code. Please try again." });
      }
      return reply.code(204).send();
    });
  });

  // --------------------------------------------------------------- otp/verify
  await fastify.register(async (scoped) => {
    await scoped.register(rateLimit, OTP_VERIFY_RATE_LIMIT);
    scoped.post("/otp/verify", async (request, reply) => {
      const parsed = otpVerifySchema.safeParse(request.body);
      if (!parsed.success) return reply.code(400).send(CODE_INVALID);
      const { phone, code } = parsed.data;

      const row = await fastify.prisma.authOtp.findFirst({
        where: { phone, consumedAt: null },
        orderBy: { createdAt: "desc" },
      });
      if (!row) return reply.code(400).send(CODE_INVALID);

      const unusable = otpUnusableReason(row);
      if (unusable === "locked") {
        return reply.code(429).send({ error: "Too many wrong codes. Request a new one." });
      }
      if (unusable) return reply.code(400).send(CODE_INVALID);

      // Count the attempt BEFORE comparing, as one guarded write. Doing it after
      // would let a burst of parallel guesses all read "attempts: 0".
      const counted = await fastify.prisma.authOtp.updateMany({
        where: { id: row.id, consumedAt: null, attempts: { lt: OTP_MAX_ATTEMPTS } },
        data: { attempts: { increment: 1 } },
      });
      if (counted.count !== 1) return reply.code(429).send({ error: "Too many wrong codes. Request a new one." });

      if (!otpMatches(secret()!, phone, code, row.codeHash)) return reply.code(400).send(CODE_INVALID);

      // Single use even under a race: only one request flips consumedAt.
      const used = await fastify.prisma.authOtp.updateMany({
        where: { id: row.id, consumedAt: null },
        data: { consumedAt: new Date() },
      });
      if (used.count !== 1) return reply.code(400).send(CODE_INVALID);

      const profile = await fastify.prisma.profile.findUnique({
        where: { phone },
        select: { id: true, role: true, isActive: true, phoneVerifiedAt: true },
      });

      if (!profile) {
        return reply.send({
          status: "signup",
          signup_token: signSignupToken(secret()!, { phone, uid: randomUUID() }),
        });
      }
      if (!profile.isActive) return reply.code(403).send({ error: "Account deactivated" });
      if (isTestPhone(phone) && !TEST_ACCOUNT_ROLES.includes(profile.role)) {
        request.log.warn({ profileId: profile.id }, "Refused the test code for a staff account");
        return reply.code(400).send(CODE_INVALID);
      }
      if (!profile.phoneVerifiedAt) {
        await fastify.prisma.profile.update({ where: { id: profile.id }, data: { phoneVerifiedAt: new Date() } });
      }
      const tokens = await issueSession(request, profile, "phone_otp");
      return reply.send({ status: "signed_in", ...tokens });
    });
  });

  // ----------------------------------------------------------------- complete
  fastify.post("/complete", async (request, reply) => {
    const header = request.headers.authorization;
    const signup = header?.startsWith("Bearer ") ? verifySignupToken(secret()!, header.slice(7)) : null;
    if (!signup) return reply.code(401).send({ error: "Verify your phone number first" });

    const parsed = completeSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "Invalid payload", details: parsed.error.flatten() });
    }
    const { fullName, role, universityId, studentId, email, riderType, password } = parsed.data;

    // The token's uid is single-use in effect: a second call hits the unique id
    // and the unique phone and is refused, rather than overwriting an account.
    const existing = await fastify.prisma.profile.findFirst({
      where: { OR: [{ id: signup.uid }, { phone: signup.phone }] },
      select: { id: true },
    });
    if (existing) return reply.code(409).send({ error: "Profile already exists" });

    const profile = await fastify.prisma.profile.create({
      data: {
        id: signup.uid,
        phone: signup.phone,
        fullName,
        role,
        universityId,
        studentId,
        email,
        riderType: role === "rider" ? riderType : null,
        passwordHash: password ? await bcrypt.hash(password, 10) : null,
        phoneVerifiedAt: new Date(),
        isTest: isTestPhone(signup.phone),
        isVerified: role === "student", // riders and shops are verified by an admin
      },
    });
    void announceSignup({ fastify, log: request.log, profile });
    const tokens = await issueSession(request, profile, "phone_otp");
    return reply.code(201).send({ profile, ...tokens });
  });

  // ------------------------------------------------------------------ refresh
  await fastify.register(async (scoped) => {
    await scoped.register(rateLimit, REFRESH_RATE_LIMIT);
    scoped.post("/refresh", async (request, reply) => {
      const parsed = refreshSchema.safeParse(request.body);
      if (!parsed.success) return reply.code(401).send({ error: "Invalid session" });
      const tokens = await rotateSession(fastify, parsed.data.refresh_token);
      if (!tokens) return reply.code(401).send({ error: "Invalid session" });
      return reply.send(tokens);
    });
  });

  // ------------------------------------------------------------------- logout
  // Not behind `authenticate`: signing out must work even if the profile was
  // since deactivated, and it needs only the session id in the token.
  fastify.post("/logout", async (request: FastifyRequest, reply: FastifyReply) => {
    const header = request.headers.authorization;
    const claims = header?.startsWith("Bearer ") ? verifyAccessToken(secret()!, header.slice(7)) : null;
    if (claims) await revokeSession(fastify, claims.sid);
    return reply.code(204).send();
  });

  // ----------------------------------------------------------- password-login
  await fastify.register(async (scoped) => {
    await scoped.register(rateLimit, LOGIN_RATE_LIMIT);
    scoped.post("/password-login", async (request, reply) => {
      const parsed = loginSchema.safeParse(request.body);
      if (!parsed.success) return reply.code(400).send({ error: "Invalid payload" });
      const { phone, password } = parsed.data;

      const profile = await fastify.prisma.profile.findUnique({
        where: { phone },
        select: { id: true, role: true, isActive: true, passwordHash: true },
      });
      const ok = await bcrypt.compare(password, profile?.passwordHash ?? DUMMY_HASH);
      if (!profile || !profile.passwordHash || !ok) return reply.code(401).send({ error: "Invalid credentials" });
      if (!profile.isActive) return reply.code(403).send({ error: "Account deactivated" });

      const tokens = await issueSession(request, profile, "password");
      return reply.send(tokens);
    });
  });
}
