import AsyncStorage from "@react-native-async-storage/async-storage";
import { AppState } from "react-native";

/**
 * Sign-in against Wave's own API (`/v1/auth/*`), shaped like the slice of
 * `supabase.auth` the app already used, so screens barely change.
 *
 * Two kinds of session live in the same slot:
 *  - a real one (access + refresh token), refreshed in the background;
 *  - a *signup* one, issued after the code of a number with no profile yet. It
 *    has no refresh token, lasts 15 minutes, and exists only so the profile
 *    screen can call `completeSignup`, which swaps it for a real session.
 *
 * The refresh token is single-use, so only one refresh runs at a time, and a
 * refresh the server refuses first checks whether another tab (web) already
 * stored a newer session, adopting it rather than signing the person out.
 */

export interface OwnSession {
  access_token: string;
  refresh_token: string;
  /** Unix seconds. */
  expires_at: number;
  /** True for the pre-profile session: no refresh, only `completeSignup` works. */
  signup?: boolean;
}

export type OwnEvent = "SIGNED_IN" | "TOKEN_REFRESHED" | "SIGNED_OUT";
type Listener = (event: OwnEvent, session: OwnSession | null) => void;

const KEY = "wave.auth.session";
const REFRESH_MARGIN_MS = 60_000;
const API_URL = () => process.env.EXPO_PUBLIC_API_URL ?? "http://localhost:4000/v1";

let current: OwnSession | null = null;
let loaded: Promise<void> | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
let inFlight: Promise<boolean> | null = null;
const listeners = new Set<Listener>();

async function readStored(): Promise<OwnSession | null> {
  try {
    const raw = await AsyncStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as OwnSession) : null;
  } catch {
    return null;
  }
}

function ensureLoaded(): Promise<void> {
  loaded ??= readStored().then((s) => {
    current = s;
    schedule();
  });
  return loaded;
}

async function store(next: OwnSession | null, event: OwnEvent) {
  current = next;
  if (next) await AsyncStorage.setItem(KEY, JSON.stringify(next)).catch(() => undefined);
  else await AsyncStorage.removeItem(KEY).catch(() => undefined);
  schedule();
  for (const listener of listeners) listener(event, current);
}

function schedule() {
  if (timer) clearTimeout(timer);
  if (!current || current.signup) return;
  const wait = Math.max(5_000, current.expires_at * 1000 - Date.now() - REFRESH_MARGIN_MS);
  timer = setTimeout(() => void refreshNow(), wait);
}

async function post(path: string, body: unknown, token?: string): Promise<Response> {
  return fetch(`${API_URL()}/auth${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body ?? {}),
  });
}

async function messageFrom(res: Response, fallback: string): Promise<string> {
  try {
    const data = (await res.json()) as { error?: string };
    return data.error ?? fallback;
  } catch {
    return fallback;
  }
}

/** One refresh at a time; resolves true when a usable session is held afterwards. */
export function refreshNow(): Promise<boolean> {
  inFlight ??= (async () => {
    try {
      await ensureLoaded();
      const mine = current;
      if (!mine || mine.signup || !mine.refresh_token) return false;
      const res = await post("/refresh", { refresh_token: mine.refresh_token });
      if (res.status === 401) {
        const other = await readStored();
        if (other && other.refresh_token !== mine.refresh_token) {
          await store(other, "TOKEN_REFRESHED"); // another tab won the race
          return true;
        }
        await store(null, "SIGNED_OUT");
        return false;
      }
      if (!res.ok) return false; // transient: keep the session and try again later
      await store((await res.json()) as OwnSession, "TOKEN_REFRESHED");
      return true;
    } catch {
      return false;
    } finally {
      inFlight = null;
    }
  })();
  return inFlight;
}

// Timers are suspended while the app is in the background, so a returning app
// checks the clock rather than trusting a timer that never fired.
AppState.addEventListener("change", (state) => {
  if (state === "active" && current && !current.signup && current.expires_at * 1000 - Date.now() < REFRESH_MARGIN_MS) {
    void refreshNow();
  }
});

export const ownAuth = {
  async signInWithOtp({ phone }: { phone: string }) {
    try {
      const res = await post("/otp/request", { phone });
      if (res.ok) return { error: null };
      return { error: { message: await messageFrom(res, "We couldn't send the code. Please try again.") } };
    } catch {
      return { error: { message: "Couldn't reach Wave. Check your connection." } };
    }
  },

  async verifyOtp({ phone, token }: { phone: string; token: string; type?: string }) {
    try {
      const res = await post("/otp/verify", { phone, code: token });
      if (!res.ok) return { error: { message: await messageFrom(res, "Invalid code") } };
      const body = (await res.json()) as
        | ({ status: "signed_in" } & OwnSession)
        | { status: "signup"; signup_token: string };
      if (body.status === "signup") {
        await store(
          {
            access_token: body.signup_token,
            refresh_token: "",
            expires_at: Math.floor(Date.now() / 1000) + 15 * 60,
            signup: true,
          },
          "SIGNED_IN",
        );
      } else {
        await store(
          { access_token: body.access_token, refresh_token: body.refresh_token, expires_at: body.expires_at },
          "SIGNED_IN",
        );
      }
      return { error: null };
    } catch {
      return { error: { message: "Couldn't reach Wave. Check your connection." } };
    }
  },

  async signInWithPassword({ phone, password }: { phone: string; password: string }) {
    try {
      const res = await post("/password-login", { phone, password });
      if (!res.ok) return { error: { message: await messageFrom(res, "Invalid credentials") } };
      const s = (await res.json()) as OwnSession;
      await store({ access_token: s.access_token, refresh_token: s.refresh_token, expires_at: s.expires_at }, "SIGNED_IN");
      return { error: null };
    } catch {
      return { error: { message: "Couldn't reach Wave. Check your connection." } };
    }
  },

  /** Turns the signup session into a real one by creating the profile. */
  async completeSignup<P>(input: Record<string, unknown>): Promise<P> {
    await ensureLoaded();
    if (!current?.signup) throw new Error("No signup in progress");
    const res = await post("/complete", input, current.access_token);
    if (!res.ok) throw new Error(await messageFrom(res, "Could not create your profile"));
    const body = (await res.json()) as { profile: P } & OwnSession;
    await store({ access_token: body.access_token, refresh_token: body.refresh_token, expires_at: body.expires_at }, "SIGNED_IN");
    return body.profile;
  },

  isSigningUp(): boolean {
    return Boolean(current?.signup);
  },

  async getSession(): Promise<{ data: { session: OwnSession | null } }> {
    await ensureLoaded();
    if (current && current.signup && current.expires_at * 1000 <= Date.now()) await store(null, "SIGNED_OUT");
    else if (current && !current.signup && current.expires_at * 1000 - Date.now() < REFRESH_MARGIN_MS) await refreshNow();
    return { data: { session: current } };
  },

  onAuthStateChange(callback: Listener) {
    listeners.add(callback);
    return { data: { subscription: { unsubscribe: () => void listeners.delete(callback) } } };
  },

  async signOut() {
    await ensureLoaded();
    const token = current?.access_token;
    // Revoke first, forget locally regardless: a failed request must never leave
    // someone looking signed in.
    if (token && !current?.signup) await post("/logout", {}, token).catch(() => undefined);
    await store(null, "SIGNED_OUT");
  },
};

/** Test hook: forget everything held in memory. */
export function __resetOwnAuthForTests() {
  current = null;
  loaded = null;
  inFlight = null;
  listeners.clear();
  if (timer) clearTimeout(timer);
}
