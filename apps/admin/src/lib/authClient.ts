import { API_URL } from "./api";
import { ownAuth } from "./ownAuth";
import { supabase } from "./supabase";

/** The slice of an auth client the admin app uses. Supabase's and `ownAuth` both satisfy it. */
export interface AdminAuthClient {
  signInWithPassword(credentials: { phone: string; password: string }): Promise<{ error: { message: string } | null }>;
  getSession(): Promise<{ data: { session: { access_token: string } | null } }>;
  onAuthStateChange(
    callback: (event: string, session: { access_token: string } | null) => void,
  ): { data: { subscription: { unsubscribe: () => void } } };
  signOut(): Promise<unknown>;
}

let chosen: Promise<AdminAuthClient> | null = null;

/**
 * Picks the sign-in the server says is live (`GET /auth/config`), once per page
 * load. Any doubt (network error, timeout, odd answer) falls back to Supabase,
 * which keeps today's behaviour until the switch is deliberately flipped.
 */
export function getAuthClient(): Promise<AdminAuthClient> {
  chosen ??= (async (): Promise<AdminAuthClient> => {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 3000);
      const res = await fetch(`${API_URL}/auth/config`, { signal: controller.signal });
      clearTimeout(timeout);
      if (res.ok && ((await res.json()) as { ownAuth?: unknown }).ownAuth === true) return ownAuth;
    } catch {
      // fall through
    }
    return supabase.auth;
  })();
  return chosen;
}
