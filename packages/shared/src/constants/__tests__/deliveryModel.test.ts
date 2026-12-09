import { describe, expect, it } from "vitest";
import {
  allocateInvoice,
  coversMargin,
  daysFromMask,
  isStandardRunOpen,
  maskFromDays,
  minimumPrice,
  orderEconomics,
  priorityDays,
  standardCutoff,
  upcomingPriorityDays,
  upcomingStandardRuns,
} from "../deliveryModel";

const MAXKG = { ripple: 3, wave: 8, swell: 15, tide: 20 };

describe("schedule", () => {
  it("Monday, Wednesday and Saturday by default; Priority is every other day", () => {
    expect(daysFromMask(74)).toEqual([1, 3, 6]);
    expect(maskFromDays([1, 3, 6])).toBe(74);
    expect(daysFromMask(18)).toEqual([1, 4]);
    expect(priorityDays()).toEqual([0, 2, 4, 5]);
  });

  it("closes a Standard run at 6pm the day before", () => {
    const sat = new Date("2026-12-12T00:00:00Z");
    expect(standardCutoff(sat).toISOString()).toBe("2026-12-11T18:00:00.000Z");
    expect(isStandardRunOpen(sat, new Date("2026-12-11T17:59:00Z"))).toBe(true);
    expect(isStandardRunOpen(sat, new Date("2026-12-11T18:00:00Z"))).toBe(false);
  });

  it("offers the next open runs, skipping a closed one", () => {
    const runs = upcomingStandardRuns(new Date("2026-12-11T19:00:00Z"), 2).map((d) => d.toISOString().slice(0, 10));
    expect(runs).toEqual(["2026-12-14", "2026-12-16"]);
  });

  it("lists Priority days from today", () => {
    const days = upcomingPriorityDays(new Date("2026-12-09T10:00:00Z"), 3).map((d) => d.toISOString().slice(0, 10));
    expect(days).toEqual(["2026-12-10", "2026-12-11", "2026-12-13"]);
  });
});

describe("allocateInvoice", () => {
  const orders = [
    { id: "a", weightKg: 6.2, size: "wave" },
    { id: "b", weightKg: 2.1, size: "ripple" },
    { id: "c", weightKg: 13, size: "swell" },
    { id: "d", weightKg: 18.7, size: "tide" },
  ];

  it("splits by weight and adds up to the invoice exactly", () => {
    const s = allocateInvoice(250, orders, "weight", MAXKG);
    expect(s.a).toBe(38.75);
    expect(s.c).toBe(81.25);
    expect(Object.values(s).reduce((x, y) => x + y, 0)).toBeCloseTo(250, 10);
  });

  it("uses the size maximum for an unweighed parcel", () => {
    const s = allocateInvoice(100, [{ id: "a", weightKg: null, size: "ripple" }, { id: "b", weightKg: 3, size: "wave" }], "weight", MAXKG);
    expect(s).toEqual({ a: 50, b: 50 });
  });

  it("equal split settles rounding on one share", () => {
    const s = allocateInvoice(100, orders.slice(0, 3), "equal", MAXKG);
    expect(Object.values(s).reduce((x, y) => x + y, 0)).toBeCloseTo(100, 10);
  });
});

describe("margins", () => {
  it("finds the lowest price for a margin", () => {
    expect(minimumPrice(185, 20)).toBe(231.25);
    expect(coversMargin(240, 185, 20)).toBe(true);
    expect(coversMargin(230, 185, 20)).toBe(false);
  });

  it("computes profit and margin", () => {
    const e = orderEconomics({ revenue: 80, unoPickup: 60, transport: 38.75, handling: 5 });
    expect(e.cost).toBe(103.75);
    expect(e.profit).toBe(-23.75);
    expect(e.marginPct).toBe(-29.69);
  });
});
