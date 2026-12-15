import { describe, expect, test } from "vitest";
import {
  hashRefreshToken,
  newRefreshToken,
  signAccessToken,
  signSignupToken,
  verifyAccessToken,
  verifySignupToken,
} from "../authTokens";
import { generateOtpCode, hashOtp, otpMatches, otpUnusableReason } from "../otp";

const SECRET = "s".repeat(40);
const T = 1_800_000_000;
const enc = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");

describe("access tokens", () => {
  const claims = { sub: "u1", sid: "s1", role: "rider" };

  test("round trips", () => {
    const token = signAccessToken(SECRET, claims, 900, T);
    expect(verifyAccessToken(SECRET, token, T + 10)).toMatchObject({ ...claims, kind: "access" });
  });

  test("rejects expiry, wrong secret and a tampered payload", () => {
    const token = signAccessToken(SECRET, claims, 900, T);
    expect(verifyAccessToken(SECRET, token, T + 900)).toBeNull();
    expect(verifyAccessToken("x".repeat(40), token, T + 1)).toBeNull();
    const [h, , s] = token.split(".");
    const forged = enc({ iss: "wave", kind: "access", sub: "admin", sid: "s1", role: "admin", iat: T, exp: T + 900 });
    expect(verifyAccessToken(SECRET, `${h}.${forged}.${s}`, T + 1)).toBeNull();
  });

  test("rejects alg none and malformed tokens", () => {
    const body = enc({ iss: "wave", kind: "access", sub: "u1", sid: "s", role: "admin", iat: T, exp: T + 900 });
    expect(verifyAccessToken(SECRET, `${enc({ alg: "none" })}.${body}.`, T + 1)).toBeNull();
    for (const bad of ["", "a.b", "a.b.c", "....", "x"]) expect(verifyAccessToken(SECRET, bad, T)).toBeNull();
  });

  test("a signup token is not an access token, and the reverse", () => {
    const signup = signSignupToken(SECRET, { phone: "+233241234567", uid: "new-id" }, 900, T);
    const access = signAccessToken(SECRET, claims, 900, T);
    expect(verifyAccessToken(SECRET, signup, T + 1)).toBeNull();
    expect(verifySignupToken(SECRET, access, T + 1)).toBeNull();
    expect(verifySignupToken(SECRET, signup, T + 1)).toMatchObject({ phone: "+233241234567", uid: "new-id" });
  });
});

describe("refresh tokens", () => {
  test("are random, long, and hash deterministically without containing the token", () => {
    const a = newRefreshToken();
    expect(a.length).toBeGreaterThanOrEqual(43);
    expect(a).not.toBe(newRefreshToken());
    expect(hashRefreshToken(a)).toBe(hashRefreshToken(a));
    expect(hashRefreshToken(a)).not.toContain(a);
  });
});

describe("otp", () => {
  test("codes are always 6 digits", () => {
    for (let i = 0; i < 200; i++) expect(generateOtpCode()).toMatch(/^\d{6}$/);
  });

  test("a hash only matches its own phone and code", () => {
    const h = hashOtp(SECRET, "+233241234567", "123456");
    expect(otpMatches(SECRET, "+233241234567", "123456", h)).toBe(true);
    expect(otpMatches(SECRET, "+233241234567", "123457", h)).toBe(false);
    expect(otpMatches(SECRET, "+233200000000", "123456", h)).toBe(false);
    expect(otpMatches("y".repeat(40), "+233241234567", "123456", h)).toBe(false);
    expect(otpMatches(SECRET, "+233241234567", "123456", "zz")).toBe(false);
  });

  test("says why a stored code cannot be tried", () => {
    const now = new Date("2026-12-15T12:00:00Z");
    const live = { expiresAt: new Date("2026-12-15T12:05:00Z"), attempts: 0, consumedAt: null };
    expect(otpUnusableReason(live, now)).toBeNull();
    expect(otpUnusableReason({ ...live, consumedAt: now }, now)).toBe("used");
    expect(otpUnusableReason({ ...live, expiresAt: now }, now)).toBe("expired");
    expect(otpUnusableReason({ ...live, attempts: 5 }, now)).toBe("locked");
  });
});
