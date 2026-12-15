import { API_URL } from "./api";

/**
 * Admin sign-in against Wave's own API (`/v1/auth/*`), shaped like the slice of
 * `supabase.auth` the admin app already uses, so the provider and login page
 * barely change.
 *
 * Tokens live in `localStorage`, like the Supabase client's did, so a new tab
 * stays signed in. (The plan called for an httpOnly cookie; that needs the API
 * to set cookies across admin.* and api.* with CSRF handling, and is left for
 * later.) Refresh tokens are single-use, so tabs must not race each other: a
 * tab whose refresh is refused first checks whether another tab already
 * stored a newer session, and adopts it instead of signing out.
 */

export interface OwnSession {
  access_token: string;
  refresh_token: string;
  /** Unix seconds. */
  expires_at: number;
}

type Listener = (event: "SIGNED_IN" | "TOKEN_REFRESHED" | "SIGNED_OUT", session: OwnSession | null) => void;

const KEY = "wave.admin.session";
const REFRESH_MARGIN_MS = 60_000;

function load(): OwnSession | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as OwnSession) : null;
  } catch {
    return null;
  }
}

let current: OwnSession | null = load();
let timer: ReturnType<typeof setTimeout> | undefined;
let inFlight: Promise<boolean> | null = null;
const listeners = new Set<Listener>();

function emit(event: Parameters<Listener>[0]) {
  for (const listener of listeners) listener(event, current);
}

function store(next: OwnSession | null, event: Parameters<Listener>[0]) {
  current = next;
  if (typeof window !== "undefined") {
    if (next) window.localStorage.setItem(KEY, JSON.stringify(next));
    else window.localStorage.removeItem(KEY);
  }
  schedule();
  emit(event);
}

function schedule() {
  if (timer) clearTimeout(timer);
  if (!current || typeof window === "undefined") return;
  const wait = Math.max(5_000, current.expires_at * 1000 - Date.now() - REFRESH_MARGIN_MS);
  timer = setTimeout(() => void refresh(), wait);
}

async function post(path: string, body: unknown, token?: string): Promise<Response> {
  return fetch(`${API_URL}/auth${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body ?? {}),
  });
}

/** One refresh at a time: the refresh token is single-use, so a second parallel call would fail. */
function refresh(): Promise<boolean> {
  if (!current) return Promise.resolve(false);
  inFlight ??= (async () => {
    try {
      const res = await post("/refresh", { refresh_token: current!.refresh_token });
      if (res.status === 401) {
        const other = load();
        if (other && other.refresh_token !== current!.refresh_token) {
          store(other, "TOKEN_REFRESHED"); // another tab won the race
          return true;
        }
        store(null, "SIGNED_OUT");
        return false;
      }
      if (!res.ok) return false; // transient: keep the session, try again soon
      const next = (await res.json()) as OwnSession;
      store(next, "TOKEN_REFRESHED");
      return true;
    } catch {
      return false;
    } finally {
      inFlight = null;
    }
  })();
  return inFlight;
}

// Follow sign-ins, refreshes and sign-outs made in other tabs.
if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (event.key !== KEY) return;
    current = load();
    schedule();
    emit(current ? "TOKEN_REFRESHED" : "SIGNED_OUT");
  });
}

export const ownAuth = {
  async signInWithPassword(credentials: { phone: string; password: string }) {
    try {
      const res = await post("/password-login", credentials);
      if (!res.ok) {
        const message = res.status === 429 ? "Too many attempts. Try again later." : "Invalid phone number or password";
        return { error: { message } };
      }
      store((await res.json()) as OwnSession, "SIGNED_IN");
      return { error: null };
    } catch {
      return { error: { message: "Could not reach the server" } };
    }
  },

  async getSession(): Promise<{ data: { session: OwnSession | null } }> {
    if (current && current.expires_at * 1000 - Date.now() < REFRESH_MARGIN_MS) await refresh();
    if (current) schedule();
    return { data: { session: current } };
  },

  onAuthStateChange(callback: Listener) {
    listeners.add(callback);
    return { data: { subscription: { unsubscribe: () => void listeners.delete(callback) } } };
  },

  async signOut() {
    const token = current?.access_token;
    // Revoke on the server first, then forget locally whatever happens: a
    // network failure must never leave the admin looking signed in.
    if (token) await post("/logout", {}, token).catch(() => undefined);
    store(null, "SIGNED_OUT");
  },
};
