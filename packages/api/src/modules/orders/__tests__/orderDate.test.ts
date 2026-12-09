import { describe, expect, test, vi, beforeEach } from "vitest";
import type { LightMyRequestResponse } from "fastify";
import type { Role } from "../../../plugins/auth";

vi.mock("../../notifications/dispatch", () => ({
  notifyOrderStatus: vi.fn(),
  notifyGoodsCostRecorded: vi.fn(),
}));
vi.mock("../../payments/refund", () => ({ endOrderWithRefund: vi.fn() }));

import { orderRoutes } from "../routes";
import { buildTestApp } from "../../../test/harness";

/**
 * `scheduledDate` was validated for its **day of the week** and nothing else, so
 * "last Sunday" was a perfectly acceptable delivery date. The rider feed filters
 * on status and campus, not on date, so such an order went live immediately —
 * for a Wave that had already happened.
 */
const STUDENT = { id: "student-1", role: "student" as Role };
const SHOP = "11111111-1111-1111-1111-111111111111";
const CHECKPOINT = "22222222-2222-2222-2222-222222222222";
const PRODUCT = "33333333-3333-3333-3333-333333333333";

/** The next occurrence of `weekday` at least two days out, as YYYY-MM-DD (UTC). */
function upcoming(weekday: number): string {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() + 1);
  do {
    d.setUTCDate(d.getUTCDate() + 1);
  } while (d.getUTCDay() !== weekday);
  return d.toISOString().slice(0, 10);
}

/** The most recent occurrence of `weekday` strictly before today. */
function past(weekday: number): string {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  do {
    d.setUTCDate(d.getUTCDate() - 1);
  } while (d.getUTCDay() !== weekday);
  return d.toISOString().slice(0, 10);
}

function makePrisma() {
  return {
    platformConfig: { findUnique: vi.fn().mockResolvedValue(null), findMany: vi.fn().mockResolvedValue([]) },
    studentDeliveryStats: { findUnique: vi.fn().mockResolvedValue(null) },
    profile: { findUnique: vi.fn().mockResolvedValue({ universityId: "uni-1" }) },
    checkpoint: { findMany: vi.fn().mockResolvedValue([{ id: CHECKPOINT, zone: null }]) },
    shop: { findFirst: vi.fn().mockResolvedValue({ id: SHOP }) },
    product: {
      findMany: vi
        .fn()
        .mockResolvedValue([{ id: PRODUCT, name: "Jollof", price: "30.00", status: "active" }]),
    },
    // `findFirst` is the anti-stacking check on the loyalty reward: the order
    // route refuses a second discounted order while one sits unpaid.
    order: {
      create: vi.fn().mockResolvedValue({ id: "order-1" }),
      findFirst: vi.fn().mockResolvedValue(null),
    },
  };
}

let prisma = makePrisma();

async function place(
  scheduledDate: string,
  extra: Record<string, unknown> = {},
): Promise<LightMyRequestResponse> {
  prisma = makePrisma();
  const app = await buildTestApp(orderRoutes, { prisma, user: STUDENT });
  const res = await app.inject({
    method: "POST",
    url: "/",
    payload: {
      orderType: "buy_for_me",
      shopId: SHOP,
      checkpointId: CHECKPOINT,
      items: [{ productId: PRODUCT, quantity: 1 }],
      deliveryDay: "sunday",
      isSpecialOrder: false,
      scheduledDate,
      ...extra,
    },
  });
  await app.close();
  return res;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("POST /orders — the Standard cut-off is enforced on the server", () => {
  test("Saturday's run closes at 6pm on Friday", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2026-12-11T19:00:00Z"));
      const late = await place("2026-12-12");
      expect(late.statusCode).toBe(400);
      expect(late.json().error).toMatch(/evening before/i);

      vi.setSystemTime(new Date("2026-12-11T17:00:00Z"));
      expect((await place("2026-12-12")).statusCode).toBe(201);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("POST /orders — the scheduled date has to be in the future", () => {
  test("refuses a Standard day that has already been and gone", async () => {
    const res = await place(past(1));

    expect(res.statusCode).toBe(400);
    expect(res.json().error).toMatch(/already passed/i);
  });

  test("accepts the next Monday", async () => {
    expect((await place(upcoming(1))).statusCode).toBe(201);
  });

  test("accepts the next Wednesday, stored under its own name", async () => {
    const res = await place(upcoming(3));
    expect(res.statusCode).toBe(201);
    const data = prisma.order.create.mock.calls.at(-1)?.[0]?.data;
    expect(data.deliveryDay).toBe("wednesday");
    expect(data.deliveryCategory).toBe("standard");
    expect(data.quoteStatus).toBeNull();
  });

  test("a Tuesday is not a Standard day", async () => {
    const res = await place(upcoming(2));
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toMatch(/Monday, Wednesday and Saturday/);
  });

  test("an old client's rush flag is ignored, never charged", async () => {
    const res = await place(upcoming(6), { isSpecialOrder: true });
    expect(res.statusCode).toBe(201);
    expect(Number(prisma.order.create.mock.calls.at(-1)?.[0]?.data.surchargeApplied)).toBe(0);
  });
});

describe("POST /orders — Priority is quoted, never priced automatically", () => {
  test("a Priority order on a Tuesday is created unpriced, waiting for a quote", async () => {
    const res = await place(upcoming(2), { deliveryCategory: "priority" });
    expect(res.statusCode).toBe(201);
    const data = prisma.order.create.mock.calls.at(-1)?.[0]?.data;
    expect(data.deliveryCategory).toBe("priority");
    expect(data.quoteStatus).toBe("requested");
    expect(Number(data.deliveryFee)).toBe(0);
  });

  test("Priority can't be asked for on a Standard day", async () => {
    const res = await place(upcoming(1), { deliveryCategory: "priority" });
    expect(res.statusCode).toBe(400);
  });
});
