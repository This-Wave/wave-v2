import { ownAuth, refreshNow, type OwnSession } from "./ownAuth";
import { getSupabase } from "./supabase";

/**
 * The one auth client the app talks to. It uses Wave's own sign-in when the
 * server says it is live (`GET /auth/config`) and Supabase otherwise, so moving
 * over is a server setting, not an app release per step. Any doubt (no
 * answer, a timeout, an odd reply) means Supabase, today's behaviour.
 */
type Session = { access_token: string; refresh_token: string };
type Change = (event: string, session: Session | null) => void;

let mode: Promise<"own" | "supabase"> | null = null;

export function authMode(): Promise<"own" | "supabase"> {
  mode ??= (async () => {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 4000);
      const base = process.env.EXPO_PUBLIC_API_URL ?? "http://localhost:4000/v1";
      const res = await fetch(`${base}/auth/config`, { signal: controller.signal });
      clearTimeout(timeout);
      if (res.ok && ((await res.json()) as { ownAuth?: unknown }).ownAuth === true) return "own";
    } catch {
      // fall through
    }
    return "supabase";
  })();
  return mode;
}

export const auth = {
  async signInWithOtp(args: { phone: string }) {
    return (await authMode()) === "own" ? ownAuth.signInWithOtp(args) : getSupabase().auth.signInWithOtp(args);
  },

  async verifyOtp(args: { phone: string; token: string; type: "sms" }) {
    return (await authMode()) === "own" ? ownAuth.verifyOtp(args) : getSupabase().auth.verifyOtp(args);
  },

  async signInWithPassword(args: { phone: string; password: string }) {
    return (await authMode()) === "own" ? ownAuth.signInWithPassword(args) : getSupabase().auth.signInWithPassword(args);
  },

  async getSession(): Promise<{ data: { session: Session | null } }> {
    return (await authMode()) === "own" ? ownAuth.getSession() : getSupabase().auth.getSession();
  },

  /** Subscribes once the mode is known; the returned handle works immediately. */
  onAuthStateChange(callback: Change) {
    let off: (() => void) | undefined;
    let cancelled = false;
    void authMode().then((m) => {
      if (cancelled) return;
      const sub =
        m === "own"
          ? ownAuth.onAuthStateChange((event, session) => callback(event, session))
          : getSupabase().auth.onAuthStateChange((event, session) => callback(event, session));
      off = () => sub.data.subscription.unsubscribe();
    });
    return {
      data: {
        subscription: {
          unsubscribe: () => {
            cancelled = true;
            off?.();
          },
        },
      },
    };
  },

  async signOut() {
    return (await authMode()) === "own" ? ownAuth.signOut() : getSupabase().auth.signOut();
  },
};

/** True while a brand-new number is between its code and its profile. */
export const isSigningUp = () => ownAuth.isSigningUp();

/** Finishes own-auth signup (creating the profile and a real session); null when not applicable. */
export async function completeOwnSignup<P>(input: Record<string, unknown>): Promise<P | null> {
  if ((await authMode()) !== "own" || !ownAuth.isSigningUp()) return null;
  return ownAuth.completeSignup<P>(input);
}

/** For the API client: after a 401, try to get a fresh token. False means give up. */
export async function refreshAfter401(): Promise<boolean> {
  return (await authMode()) === "own" ? refreshNow() : false;
}

export type { OwnSession };
