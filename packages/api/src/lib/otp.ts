import { createHmac, randomInt, timingSafeEqual } from "node:crypto";

/**
 * Phone one-time codes, replacing Supabase's OTP.
 *
 * A 6-digit code has only a million possibilities, so the protection is not the
 * hash, it is the limits around it: a short life, a handful of attempts, and a
 * cap on how many codes one number can request. The HMAC (keyed with the server
 * secret and bound to the phone) simply means a leaked database row cannot be
 * turned back into a usable code, nor replayed against a different number.
 */

export const OTP_TTL_SECONDS = 5 * 60;
export const OTP_MAX_ATTEMPTS = 5;
/** Codes one phone may request in OTP_REQUEST_WINDOW_SECONDS. */
export const OTP_MAX_REQUESTS = 3;
export const OTP_REQUEST_WINDOW_SECONDS = 10 * 60;

export function generateOtpCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, "0");
}

export function hashOtp(secret: string, phone: string, code: string): string {
  return createHmac("sha256", secret).update(`${phone}\n${code}`).digest("hex");
}

export function otpMatches(secret: string, phone: string, code: string, storedHash: string): boolean {
  const given = Buffer.from(hashOtp(secret, phone, code), "hex");
  const stored = Buffer.from(storedHash, "hex");
  return given.length === stored.length && timingSafeEqual(given, stored);
}

export type OtpRow = { expiresAt: Date; attempts: number; consumedAt: Date | null };

/** Why a stored code cannot be tried at all, or null when it is still live. */
export function otpUnusableReason(row: OtpRow, at = new Date()): "expired" | "used" | "locked" | null {
  if (row.consumedAt) return "used";
  if (row.expiresAt.getTime() <= at.getTime()) return "expired";
  if (row.attempts >= OTP_MAX_ATTEMPTS) return "locked";
  return null;
}
