import AsyncStorage from "@react-native-async-storage/async-storage";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

let client: SupabaseClient | null = null;

/**
 * Built on first use, not at import: `lib/api.ts` reaches this file through the
 * auth client, so a module-level `createClient` would run (and throw on a
 * missing URL) in every test and every screen that merely imports the API, even
 * once Wave's own sign-in is live and Supabase is never touched.
 */
export function getSupabase(): SupabaseClient {
  client ??= createClient(process.env.EXPO_PUBLIC_SUPABASE_URL!, process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY!, {
    auth: {
      storage: AsyncStorage,
      autoRefreshToken: true,
      persistSession: true,
      detectSessionInUrl: false,
    },
  });
  return client;
}
