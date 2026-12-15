import { beforeEach, describe, expect, test, vi } from "vitest";

const store = vi.hoisted(() => new Map<string, string>());
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: async (k: string) => store.get(k) ?? null,
    setItem: async (k: string, v: string) => void store.set(k, v),
    removeItem: async (k: string) => void store.delete(k),
  },
}));

import { __resetOwnAuthForTests, ownAuth } from "../ownAuth";

const KEY = "wave.auth.session";
const soon = () => Math.floor(Date.now() / 1000) + 5;
const later = () => Math.floor(Date.now() / 1000) + 900;

type Call = { path: string; auth: boolean; body: unknown };
let calls: Call[];
let responder: (path: string, body: unknown) => { status: number; json: unknown };

beforeEach(() => {
  store.clear();
  calls = [];
  __resetOwnAuthForTests();
  responder = () => ({ status: 200, json: {} });
  vi.stubGlobal("fetch", async (url: string, init: { body: string; headers: Record<string, string> }) => {
    const path = url.replace(/^.*\/auth/, "");
    const body = JSON.parse(init.body);
    calls.push({ path, auth: Boolean(init.headers.Authorization), body });
    const r = responder(path, body);
    return { ok: r.status < 400, status: r.status, json: async () => r.json };
  });
});

describe("otp sign-in", () => {
  test("a returning number gets a real session and listeners hear about it", async () => {
    responder = () => ({ status: 200, json: { status: "signed_in", access_token: "a1", refresh_token: "r1", expires_at: later() } });
    const events: string[] = [];
    ownAuth.onAuthStateChange((e) => events.push(e));
    expect((await ownAuth.verifyOtp({ phone: "+233241234567", token: "123456" })).error).toBeNull();
    expect((await ownAuth.getSession()).data.session?.access_token).toBe("a1");
    expect(events).toEqual(["SIGNED_IN"]);
    expect(calls[0]).toMatchObject({ path: "/otp/verify", body: { phone: "+233241234567", code: "123456" } });
  });

  test("a new number gets only a signup session, with no refresh token", async () => {
    responder = () => ({ status: 200, json: { status: "signup", signup_token: "sig" } });
    await ownAuth.verifyOtp({ phone: "+233241234567", token: "123456" });
    const session = (await ownAuth.getSession()).data.session!;
    expect(session).toMatchObject({ access_token: "sig", refresh_token: "", signup: true });
    expect(ownAuth.isSigningUp()).toBe(true);
  });

  test("a wrong code surfaces the server's message and stores nothing", async () => {
    responder = () => ({ status: 400, json: { error: "That code is invalid or has expired" } });
    const res = await ownAuth.verifyOtp({ phone: "+233241234567", token: "000000" });
    expect(res.error?.message).toBe("That code is invalid or has expired");
    expect(store.size).toBe(0);
  });

  test("request errors read well, including when offline", async () => {
    responder = () => ({ status: 429, json: { error: "Too many codes requested. Try again in a few minutes." } });
    expect((await ownAuth.signInWithOtp({ phone: "+233241234567" })).error?.message).toMatch(/Too many codes/);
    vi.stubGlobal("fetch", async () => {
      throw new Error("offline");
    });
    expect((await ownAuth.signInWithOtp({ phone: "+233241234567" })).error?.message).toMatch(/connection/);
  });
});

describe("completing signup", () => {
  test("swaps the signup session for a real one and returns the profile", async () => {
    responder = (path) =>
      path === "/otp/verify"
        ? { status: 200, json: { status: "signup", signup_token: "sig" } }
        : { status: 201, json: { profile: { id: "p1" }, access_token: "a1", refresh_token: "r1", expires_at: later() } };
    await ownAuth.verifyOtp({ phone: "+233241234567", token: "123456" });
    const profile = await ownAuth.completeSignup<{ id: string }>({ fullName: "Ama Serwaa", role: "student" });
    expect(profile.id).toBe("p1");
    expect(calls.at(-1)).toMatchObject({ path: "/complete", auth: true });
    expect(ownAuth.isSigningUp()).toBe(false);
    expect((await ownAuth.getSession()).data.session?.refresh_token).toBe("r1");
  });

  test("refuses when no signup is in progress", async () => {
    await expect(ownAuth.completeSignup({ fullName: "x" })).rejects.toThrow("No signup in progress");
  });
});

describe("refresh", () => {
  const seed = (s: object) => store.set(KEY, JSON.stringify(s));

  test("a near-expiry session refreshes on read, and parallel reads refresh once", async () => {
    seed({ access_token: "a1", refresh_token: "r1", expires_at: soon() });
    responder = () => ({ status: 200, json: { access_token: "a2", refresh_token: "r2", expires_at: later() } });
    const [x, y] = await Promise.all([ownAuth.getSession(), ownAuth.getSession()]);
    expect(calls.filter((c) => c.path === "/refresh")).toHaveLength(1);
    expect(x.data.session?.access_token).toBe("a2");
    expect(y.data.session?.access_token).toBe("a2");
  });

  test("a refused refresh signs out and clears storage", async () => {
    seed({ access_token: "a1", refresh_token: "r1", expires_at: soon() });
    responder = () => ({ status: 401, json: {} });
    const events: string[] = [];
    ownAuth.onAuthStateChange((e) => events.push(e));
    expect((await ownAuth.getSession()).data.session).toBeNull();
    expect(store.has(KEY)).toBe(false);
    expect(events).toContain("SIGNED_OUT");
  });

  test("losing the refresh race adopts the newer stored session instead of signing out", async () => {
    seed({ access_token: "a1", refresh_token: "r1", expires_at: soon() });
    responder = () => {
      store.set(KEY, JSON.stringify({ access_token: "a-new", refresh_token: "r-new", expires_at: later() }));
      return { status: 401, json: {} };
    };
    expect((await ownAuth.getSession()).data.session?.access_token).toBe("a-new");
    expect(store.has(KEY)).toBe(true);
  });

  test("a network blip keeps the session", async () => {
    seed({ access_token: "a1", refresh_token: "r1", expires_at: soon() });
    responder = () => ({ status: 503, json: {} });
    expect((await ownAuth.getSession()).data.session?.access_token).toBe("a1");
    expect(store.has(KEY)).toBe(true);
  });

  test("an expired signup session is dropped", async () => {
    seed({ access_token: "sig", refresh_token: "", expires_at: Math.floor(Date.now() / 1000) - 10, signup: true });
    expect((await ownAuth.getSession()).data.session).toBeNull();
    expect(calls).toHaveLength(0);
  });
});

describe("sign out", () => {
  test("revokes on the server, then clears, even if the request fails", async () => {
    store.set(KEY, JSON.stringify({ access_token: "a1", refresh_token: "r1", expires_at: later() }));
    vi.stubGlobal("fetch", async () => {
      throw new Error("offline");
    });
    await ownAuth.signOut();
    expect(store.has(KEY)).toBe(false);
    expect((await ownAuth.getSession()).data.session).toBeNull();
  });

  test("calls /logout with the bearer for a real session", async () => {
    store.set(KEY, JSON.stringify({ access_token: "a1", refresh_token: "r1", expires_at: later() }));
    await ownAuth.signOut();
    expect(calls).toEqual([{ path: "/logout", auth: true, body: {} }]);
  });
});
