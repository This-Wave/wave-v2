import bcrypt from "bcrypt";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { buildTestApp } from "../../../test/harness";
import { ownAuthRoutes } from "../ownAuth";
import { hashOtp } from "../../../lib/otp";
import { signAccessToken, verifyAccessToken } from "../../../lib/authTokens";

const { sendOtpSms } = vi.hoisted(() => ({ sendOtpSms: vi.fn() }));
vi.mock("../../../lib/sms", () => ({
  sendOtpSms,
  SmsSendError: class SmsSendError extends Error {},
}));
vi.mock("../../notifications/teamAlerts", () => ({ announceSignup: vi.fn() }));

const SECRET = "t".repeat(40);
const PHONE = "+233241234567";

type Row = Record<string, any>;

/** Just enough of Prisma, in memory, for the models these routes touch. */
function makeDb() {
  const otps: Row[] = [];
  const sessions: Row[] = [];
  const profiles: Row[] = [];
  let n = 0;
  const id = () => `id-${++n}`;
  const match = (row: Row, where: Row): boolean =>
    Object.entries(where).every(([k, v]) => {
      if (k === "OR") return (v as Row[]).some((w) => match(row, w));
      if (v && typeof v === "object" && !(v instanceof Date)) {
        if ("lt" in v) return row[k] < v.lt;
        if ("gte" in v) return row[k] >= v.gte;
        return true;
      }
      return row[k] === v;
    });
  const apply = (row: Row, data: Row) => {
    for (const [k, v] of Object.entries(data)) {
      row[k] = v && typeof v === "object" && "increment" in v ? row[k] + v.increment : v;
    }
  };
  const model = (rows: Row[], defaults: () => Row) => ({
    create: async ({ data }: { data: Row }) => {
      const row = { id: id(), ...defaults(), ...data };
      rows.push(row);
      return row;
    },
    findUnique: async ({ where }: { where: Row }) => rows.find((r) => match(r, where)) ?? null,
    findFirst: async ({ where, orderBy }: { where: Row; orderBy?: Row }) => {
      const found = rows.filter((r) => match(r, where));
      if (orderBy?.createdAt === "desc") found.sort((a, b) => b.createdAt - a.createdAt);
      return found[0] ?? null;
    },
    count: async ({ where }: { where: Row }) => rows.filter((r) => match(r, where)).length,
    update: async ({ where, data }: { where: Row; data: Row }) => {
      const row = rows.find((r) => match(r, where))!;
      apply(row, data);
      return row;
    },
    updateMany: async ({ where, data }: { where: Row; data: Row }) => {
      const hit = rows.filter((r) => match(r, where));
      hit.forEach((r) => apply(r, data));
      return { count: hit.length };
    },
  });
  const prisma = {
    authOtp: model(otps, () => ({ attempts: 0, consumedAt: null, createdAt: Date.now() })),
    authSession: model(sessions, () => ({ revokedAt: null, createdAt: Date.now() })),
    profile: model(profiles, () => ({ isActive: true, phoneVerifiedAt: null, passwordHash: null })),
    auditEvent: { create: vi.fn(async ({ data }: { data: Row }) => data) },
  };
  return { prisma, otps, sessions, profiles };
}

async function setup(env: Record<string, unknown> = { AUTH_JWT_SECRET: SECRET, MNOTIFY_API_KEY: "key" }) {
  const db = makeDb();
  const app = await buildTestApp((f) => ownAuthRoutes(f), { prisma: db.prisma, env: env as never, prefix: "/v1/auth" });
  const post = (url: string, body?: unknown, token?: string) =>
    app.inject({
      method: "POST",
      url: `/v1/auth${url}`,
      payload: body as never,
      headers: token ? { authorization: `Bearer ${token}` } : {},
    });
  // Seeds a live code the way /otp/request would have stored it.
  const seedOtp = (code: string, over: Row = {}) =>
    db.otps.push({
      id: `otp-${db.otps.length}`,
      phone: PHONE,
      codeHash: hashOtp(SECRET, PHONE, code),
      expiresAt: new Date(Date.now() + 60_000),
      attempts: 0,
      consumedAt: null,
      createdAt: Date.now(),
      ...over,
    });
  return { db, post, seedOtp };
}

// Braces matter: a returned function is run by vitest as the test's cleanup.
beforeEach(() => {
  sendOtpSms.mockReset().mockResolvedValue(undefined);
});

describe("GET /config", () => {
  test("says whether own auth is on, and is reachable either way", async () => {
    for (const [env, expected] of [[{ AUTH_JWT_SECRET: SECRET }, true], [{}, false]] as const) {
      const db = makeDb();
      const app = await buildTestApp((f) => ownAuthRoutes(f), { prisma: db.prisma, env: env as never });
      const res = await app.inject({ method: "GET", url: "/config" });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ ownAuth: expected });
    }
  });
});

describe("feature switch", () => {
  test("every route is a 404 until AUTH_JWT_SECRET is set", async () => {
    const { post } = await setup({});
    for (const url of ["/otp/request", "/otp/verify", "/complete", "/refresh", "/logout", "/password-login"]) {
      expect((await post(url, {})).statusCode).toBe(404);
    }
  });
});

describe("POST /otp/request", () => {
  test("stores only a hash and texts the code", async () => {
    const { db, post } = await setup();
    const res = await post("/otp/request", { phone: PHONE });
    expect(res.statusCode).toBe(204);
    const code = sendOtpSms.mock.calls[0]![0].otp as string;
    expect(code).toMatch(/^\d{6}$/);
    expect(db.otps[0]!.codeHash).toBe(hashOtp(SECRET, PHONE, code));
    expect(JSON.stringify(db.otps)).not.toContain(code);
  });

  test("rejects a malformed number without sending anything", async () => {
    const { post } = await setup();
    expect((await post("/otp/request", { phone: "0241234567" })).statusCode).toBe(400);
    expect(sendOtpSms).not.toHaveBeenCalled();
  });

  test("caps codes per number", async () => {
    const { post } = await setup();
    for (let i = 0; i < 3; i++) expect((await post("/otp/request", { phone: PHONE })).statusCode).toBe(204);
    expect((await post("/otp/request", { phone: PHONE })).statusCode).toBe(429);
    expect(sendOtpSms).toHaveBeenCalledTimes(3);
  });

  test("an SMS failure burns the code and returns 502", async () => {
    sendOtpSms.mockRejectedValue(new Error("down"));
    const { db, post } = await setup();
    expect((await post("/otp/request", { phone: PHONE })).statusCode).toBe(502);
    expect(db.otps[0]!.consumedAt).not.toBeNull();
  });
});

describe("POST /otp/verify", () => {
  test("a new number gets a signup token and no session", async () => {
    const { db, post, seedOtp } = await setup();
    seedOtp("123456");
    const res = await post("/otp/verify", { phone: PHONE, code: "123456" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ status: "signup" });
    expect(res.json().signup_token).toBeTruthy();
    expect(db.sessions).toHaveLength(0);
  });

  test("a known number is signed in and marked verified", async () => {
    const { db, post, seedOtp } = await setup();
    db.profiles.push({ id: "p1", phone: PHONE, role: "student", isActive: true, phoneVerifiedAt: null });
    seedOtp("123456");
    const res = await post("/otp/verify", { phone: PHONE, code: "123456" });
    const body = res.json();
    expect(body.status).toBe("signed_in");
    expect(verifyAccessToken(SECRET, body.access_token)).toMatchObject({ sub: "p1", role: "student" });
    expect(db.sessions).toHaveLength(1);
    expect(db.profiles[0]!.phoneVerifiedAt).toBeInstanceOf(Date);
  });

  test("a code works once", async () => {
    const { post, seedOtp } = await setup();
    seedOtp("123456");
    expect((await post("/otp/verify", { phone: PHONE, code: "123456" })).statusCode).toBe(200);
    expect((await post("/otp/verify", { phone: PHONE, code: "123456" })).statusCode).toBe(400);
  });

  test("wrong, expired and unknown all look the same", async () => {
    const { post, seedOtp } = await setup();
    seedOtp("123456");
    const wrong = await post("/otp/verify", { phone: PHONE, code: "000000" });
    expect(wrong.statusCode).toBe(400);
    expect((await post("/otp/verify", { phone: "+233200000000", code: "123456" })).json()).toEqual(wrong.json());
  });

  test("five wrong guesses lock the code even if the sixth is right", async () => {
    const { post, seedOtp } = await setup();
    seedOtp("123456");
    for (let i = 0; i < 5; i++) await post("/otp/verify", { phone: PHONE, code: "000000" });
    expect((await post("/otp/verify", { phone: PHONE, code: "123456" })).statusCode).toBe(429);
  });

  test("an expired code is refused", async () => {
    const { post, seedOtp } = await setup();
    seedOtp("123456", { expiresAt: new Date(Date.now() - 1000) });
    expect((await post("/otp/verify", { phone: PHONE, code: "123456" })).statusCode).toBe(400);
  });

  test("a deactivated account cannot sign in", async () => {
    const { db, post, seedOtp } = await setup();
    db.profiles.push({ id: "p1", phone: PHONE, role: "student", isActive: false });
    seedOtp("123456");
    expect((await post("/otp/verify", { phone: PHONE, code: "123456" })).statusCode).toBe(403);
    expect(db.sessions).toHaveLength(0);
  });
});

describe("signup then sessions", () => {
  async function signupToken(ctx: Awaited<ReturnType<typeof setup>>) {
    ctx.seedOtp("123456");
    return (await ctx.post("/otp/verify", { phone: PHONE, code: "123456" })).json().signup_token as string;
  }

  test("complete creates the profile with the verified phone and signs in", async () => {
    const ctx = await setup();
    const token = await signupToken(ctx);
    const res = await ctx.post("/complete", { fullName: "Ama Serwaa", role: "student", password: "password123" }, token);
    expect(res.statusCode).toBe(201);
    expect(ctx.db.profiles[0]).toMatchObject({ phone: PHONE, fullName: "Ama Serwaa", isVerified: true });
    expect(await bcrypt.compare("password123", ctx.db.profiles[0]!.passwordHash)).toBe(true);
    expect(res.json().access_token).toBeTruthy();
  });

  test("complete cannot be replayed or used without a signup token", async () => {
    const ctx = await setup();
    const token = await signupToken(ctx);
    const body = { fullName: "Ama Serwaa", role: "student" };
    expect((await ctx.post("/complete", body, token)).statusCode).toBe(201);
    expect((await ctx.post("/complete", body, token)).statusCode).toBe(409);
    expect((await ctx.post("/complete", body)).statusCode).toBe(401);
    const access = signAccessToken(SECRET, { sub: "p", sid: "s", role: "student" });
    expect((await ctx.post("/complete", body, access)).statusCode).toBe(401);
  });

  test("refresh rotates the token, and the old one stops working", async () => {
    const ctx = await setup();
    const token = await signupToken(ctx);
    const first = (await ctx.post("/complete", { fullName: "Ama Serwaa", role: "student" }, token)).json();
    const second = await ctx.post("/refresh", { refresh_token: first.refresh_token });
    expect(second.statusCode).toBe(200);
    expect(second.json().refresh_token).not.toBe(first.refresh_token);
    expect((await ctx.post("/refresh", { refresh_token: first.refresh_token })).statusCode).toBe(401);
    expect((await ctx.post("/refresh", { refresh_token: second.json().refresh_token })).statusCode).toBe(200);
  });

  test("logout revokes the session so refresh fails", async () => {
    const ctx = await setup();
    const token = await signupToken(ctx);
    const s = (await ctx.post("/complete", { fullName: "Ama Serwaa", role: "student" }, token)).json();
    expect((await ctx.post("/logout", {}, s.access_token)).statusCode).toBe(204);
    expect(ctx.db.sessions[0]!.revokedAt).toBeInstanceOf(Date);
    expect((await ctx.post("/refresh", { refresh_token: s.refresh_token })).statusCode).toBe(401);
  });

  test("a refresh for a banned user is refused", async () => {
    const ctx = await setup();
    const token = await signupToken(ctx);
    const s = (await ctx.post("/complete", { fullName: "Ama Serwaa", role: "student" }, token)).json();
    ctx.db.profiles[0]!.isActive = false;
    expect((await ctx.post("/refresh", { refresh_token: s.refresh_token })).statusCode).toBe(401);
  });

  test("admin sessions get a 12 hour deadline, customers about 90 days", async () => {
    const ctx = await setup();
    ctx.db.profiles.push(
      { id: "a1", phone: "+233200000001", role: "admin", isActive: true, passwordHash: await bcrypt.hash("password123", 4) },
      { id: "c1", phone: "+233200000002", role: "student", isActive: true, passwordHash: await bcrypt.hash("password123", 4) },
    );
    await ctx.post("/password-login", { phone: "+233200000001", password: "password123" });
    await ctx.post("/password-login", { phone: "+233200000002", password: "password123" });
    const hours = (i: number) => (ctx.db.sessions[i]!.expiresAt.getTime() - Date.now()) / 3_600_000;
    expect(hours(0)).toBeGreaterThan(11);
    expect(hours(0)).toBeLessThan(12.1);
    expect(hours(1)).toBeGreaterThan(24 * 89);
  });
});

describe("POST /password-login", () => {
  test("signs in with the right password and refuses wrong, unknown and passwordless accounts alike", async () => {
    const ctx = await setup();
    ctx.db.profiles.push(
      { id: "p1", phone: PHONE, role: "student", isActive: true, passwordHash: await bcrypt.hash("password123", 4) },
      { id: "p2", phone: "+233200000009", role: "student", isActive: true, passwordHash: null },
    );
    expect((await ctx.post("/password-login", { phone: PHONE, password: "password123" })).statusCode).toBe(200);
    const bad = await ctx.post("/password-login", { phone: PHONE, password: "wrongpassword" });
    expect(bad.statusCode).toBe(401);
    expect((await ctx.post("/password-login", { phone: "+233299999999", password: "password123" })).json()).toEqual(bad.json());
    expect((await ctx.post("/password-login", { phone: "+233200000009", password: "password123" })).json()).toEqual(bad.json());
  });
});

describe("test account", () => {
  const env = {
    AUTH_JWT_SECRET: SECRET,
    MNOTIFY_API_KEY: "key",
    AUTH_TEST_PHONE: PHONE,
    AUTH_TEST_CODE: "424242",
  };
  const signIn = async (post: Awaited<ReturnType<typeof setup>>["post"], code = "424242") => {
    expect((await post("/otp/request", { phone: PHONE })).statusCode).toBe(204);
    return post("/otp/verify", { phone: PHONE, code });
  };

  test("signs in with the fixed code and sends no SMS", async () => {
    const { db, post } = await setup(env);
    db.profiles.push({ id: "p1", phone: PHONE, role: "student", isActive: true, phoneVerifiedAt: null });
    expect((await signIn(post)).json().status).toBe("signed_in");
    expect(sendOtpSms).not.toHaveBeenCalled();
  });

  test("works without an SMS key, and another number still gets a random code by SMS", async () => {
    const { post } = await setup({ ...env, MNOTIFY_API_KEY: undefined });
    expect((await post("/otp/request", { phone: PHONE })).statusCode).toBe(204);
    expect((await post("/otp/request", { phone: "+233200000000" })).statusCode).toBe(500);
  });

  test("is refused for staff and dispatcher accounts", async () => {
    for (const role of ["admin", "dispatcher"]) {
      const { db, post } = await setup(env);
      db.profiles.push({ id: "p1", phone: PHONE, role, isActive: true, phoneVerifiedAt: null });
      expect((await signIn(post)).statusCode).toBe(400);
      expect(db.sessions).toHaveLength(0);
    }
  });

  test("an account created from it is marked as a test account", async () => {
    const { db, post } = await setup(env);
    const { signup_token } = (await signIn(post)).json();
    const res = await post("/complete", { fullName: "Store Reviewer", role: "student" }, signup_token);
    expect(res.statusCode).toBe(201);
    expect(db.profiles[0]!.isTest).toBe(true);
  });
});
