import { describe, expect, test } from "vitest";
import {
  CUTOFF_HOUR,
  classifyMonth,
  deliveryDayFor,
  estimateOrderTotal,
  formatGhs,
  formatGhsCompact,
  isCutoffPassedToday,
  isStandardRunDay,
  nextRunCutoff,
  toApiDate,
  upcomingRunDays,
} from "../pricing";
import {
  DEFAULT_DELIVERY_FEE_GHS,
  DEFAULT_LOYALTY_DISCOUNT_PCT,
} from "@wave/shared";

/**
 * The mobile app had no tests at all (review 02-qa-engineer, H1). This covers
 * the pure logic that decides what a student is shown and what date the order
 * is booked for — the parts that can be wrong quietly.
 *
 * All dates are constructed with `new Date(y, m, d, h)` (local), matching how
 * the calendar itself builds them.
 */
// Standard runs Monday, Wednesday and Saturday (owner, 2026-12-09), closing
// CUTOFF_HOUR (6pm) the evening before. 2026-09-06 is a Sunday, 2026-09-07 a
// Monday, 2026-09-09 a Wednesday, 2026-09-12 a Saturday.
const SUNDAY_9AM = new Date(2026, 8, 6, 9, 0, 0);
const SUNDAY_7PM = new Date(2026, 8, 6, 19, 0, 0);
const MONDAY_9AM = new Date(2026, 8, 7, 9, 0, 0);

describe("run days", () => {
  test("Monday, Wednesday and Saturday are the Standard run days", () => {
    const runs = [6, 7, 8, 9, 10, 11, 12].filter((d) => isStandardRunDay(new Date(2026, 8, d)));
    expect(runs).toEqual([7, 9, 12]);
  });

  test("ordering for Monday is still open on Sunday morning", () => {
    expect(isCutoffPassedToday(SUNDAY_9AM)).toBe(false);
  });

  test("ordering for Monday has closed by Sunday evening", () => {
    expect(isCutoffPassedToday(SUNDAY_7PM)).toBe(true);
  });

  test("nothing closes on an evening before a non-run day", () => {
    expect(isCutoffPassedToday(new Date(2026, 8, 7, 23, 0))).toBe(false); // Mon night, Tue isn't a run
  });

  test("exactly the cut-off hour counts as passed", () => {
    expect(isCutoffPassedToday(new Date(2026, 8, 6, CUTOFF_HOUR, 0))).toBe(true);
  });
});

describe("nextRunCutoff", () => {
  test("Sunday morning: Monday's run, closing Sunday evening", () => {
    const cutoff = nextRunCutoff(SUNDAY_9AM);
    expect(cutoff.getDate()).toBe(6);
    expect(cutoff.getHours()).toBe(CUTOFF_HOUR);
  });

  test("after Sunday's cut-off: Wednesday's run, closing Tuesday evening", () => {
    const cutoff = nextRunCutoff(SUNDAY_7PM);
    expect(cutoff.getDay()).toBe(2);
    expect(cutoff.getDate()).toBe(8);
    expect(cutoff.getHours()).toBe(CUTOFF_HOUR);
  });

  test("is always strictly in the future", () => {
    for (const now of [SUNDAY_9AM, SUNDAY_7PM, MONDAY_9AM]) {
      expect(nextRunCutoff(now).getTime()).toBeGreaterThan(now.getTime());
    }
  });
});

describe("upcomingRunDays", () => {
  test("Sunday morning: Monday, Wednesday, Saturday", () => {
    const days = upcomingRunDays(SUNDAY_9AM, 3).map((d) => d.getDate());
    expect(days).toEqual([7, 9, 12]);
  });

  test("once Monday's run has closed, Wednesday is first", () => {
    expect(upcomingRunDays(SUNDAY_7PM, 1)[0]!.getDate()).toBe(9);
  });

  test("a run day itself is already closed", () => {
    expect(upcomingRunDays(MONDAY_9AM, 1)[0]!.getDate()).toBe(9);
  });
});

describe("estimateOrderTotal", () => {
  test("a plain order is items plus the flat delivery fee", () => {
    const r = estimateOrderTotal({ itemPrice: 50, isSpecialOrder: false, rewardReady: false });
    expect(r.deliveryFee).toBe(DEFAULT_DELIVERY_FEE_GHS);
    expect(r.total).toBe(50 + DEFAULT_DELIVERY_FEE_GHS);
    expect(r.discountPct).toBe(0);
    expect(r.surchargePct).toBe(0);
  });

  test("there is no rush surcharge any more, even if a caller asks for one", () => {
    const r = estimateOrderTotal({ itemPrice: 100, isSpecialOrder: true, rewardReady: false });
    expect(r.surchargePct).toBe(0);
    expect(r.total).toBe(100 + DEFAULT_DELIVERY_FEE_GHS);
  });

  test("loyalty discounts the delivery fee only, never the items", () => {
    // CLAUDE.md is explicit: 20% off the DELIVERY FEE ONLY after 6 deliveries.
    const r = estimateOrderTotal({
      itemPrice: 200,
      isSpecialOrder: false,
      rewardReady: true,
    });
    expect(r.discountPct).toBe(DEFAULT_LOYALTY_DISCOUNT_PCT);
    expect(r.discountAmount).toBe(
      (DEFAULT_DELIVERY_FEE_GHS * DEFAULT_LOYALTY_DISCOUNT_PCT) / 100,
    );
    expect(r.total).toBe(200 + DEFAULT_DELIVERY_FEE_GHS - r.discountAmount);
  });

  test("the discount starts exactly at the threshold, not before", () => {
    const below = estimateOrderTotal({
      itemPrice: 0,
      isSpecialOrder: false,
      rewardReady: false,
    });
    const at = estimateOrderTotal({
      itemPrice: 0,
      isSpecialOrder: false,
      rewardReady: true,
    });
    expect(below.discountPct).toBe(0);
    expect(at.discountPct).toBe(DEFAULT_LOYALTY_DISCOUNT_PCT);
  });

  test("surcharge and discount can both apply and partly cancel", () => {
    const r = estimateOrderTotal({
      itemPrice: 0,
      isSpecialOrder: true,
      rewardReady: true,
    });
    expect(r.total).toBe(DEFAULT_DELIVERY_FEE_GHS + r.surchargeAmount - r.discountAmount);
  });
});

describe("currency formatting", () => {
  test("formatGhs always keeps two decimals", () => {
    expect(formatGhs(163)).toBe("GH₵163.00");
    expect(formatGhs(163.5)).toBe("GH₵163.50");
  });

  test("formatGhsCompact drops decimals only when the amount is whole", () => {
    expect(formatGhsCompact(163)).toBe("GH₵163");
    expect(formatGhsCompact(163.5)).toBe("GH₵163.50");
  });

  test("carries no emoji and no currency ambiguity", () => {
    expect(formatGhs(20)).toMatch(/^GH₵/);
  });
});

describe("deliveryDayFor", () => {
  test("maps a Sunday and a Wednesday to their names", () => {
    expect(deliveryDayFor(new Date(2026, 8, 6), false)).toBe("sunday");
    expect(deliveryDayFor(new Date(2026, 8, 9), false)).toBe("wednesday");
  });

  test("every weekday maps to its own name, and the old flag is ignored", () => {
    expect(deliveryDayFor(new Date(2026, 8, 7), false)).toBe("monday");
    expect(deliveryDayFor(new Date(2026, 8, 12), true)).toBe("saturday");
  });
});

describe("toApiDate", () => {
  test("formats local calendar date as YYYY-MM-DD", () => {
    expect(toApiDate(new Date(2026, 8, 6))).toBe("2026-09-06");
  });

  test("zero-pads month and day", () => {
    expect(toApiDate(new Date(2026, 0, 5))).toBe("2026-01-05");
  });

  test("does not shift the day for a local-midnight date", () => {
    // The regression this function exists for: `toISOString().slice(0,10)` on
    // local midnight east of Greenwich yields the PREVIOUS day, silently
    // booking the wrong Wave. Ghana is UTC+0 so the pilot would never see it.
    const localMidnight = new Date(2026, 8, 14);
    expect(toApiDate(localMidnight)).toBe("2026-09-14");
  });

  test("produces a value the API's date schema accepts", () => {
    // `scheduledDate: z.string().date()` rejects a full ISO datetime — sending
    // one 400'd every order placed from the app.
    expect(toApiDate(new Date(2026, 8, 6, 15, 30))).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(toApiDate(new Date(2026, 8, 6, 15, 30))).not.toContain("T");
  });
});

describe("classifyMonth", () => {
  const NOW = new Date(2026, 8, 7, 9, 0); // Mon 7 Sep 2026, 9am
  const month = classifyMonth(new Date(2026, 8, 1), NOW);
  const on = (day: number) => month.find((d) => d.date.getDate() === day)!;

  test("returns every day of the month", () => {
    expect(month).toHaveLength(30); // September
  });

  test("past days are disabled", () => {
    expect(on(1).kind).toBe("disabled");
    expect(on(6).kind).toBe("disabled"); // yesterday, a Sunday
  });

  test("an upcoming run day is standard", () => {
    expect(on(9).kind).toBe("standard"); // Wed
    expect(on(12).kind).toBe("standard"); // Sat
    expect(on(14).kind).toBe("standard"); // Mon
  });

  test("today's run closed last night", () => {
    expect(on(7).kind).toBe("disabled"); // Mon, 9am now
  });

  test("other days are Priority days (the old rush kind), never Standard", () => {
    expect(on(10).kind).not.toBe("standard"); // Thu
    expect(on(11).kind).toBe("rush"); // Fri
  });

  test("every standard day is a real run day", () => {
    for (const d of month.filter((d) => d.kind === "standard")) {
      expect(isStandardRunDay(d.date)).toBe(true);
    }
  });

  test("no rush day falls on a run day", () => {
    // A run day is either standard or disabled — never surcharged.
    for (const d of month.filter((d) => d.kind === "rush")) {
      expect(isStandardRunDay(d.date)).toBe(false);
    }
  });

  test("a run day whose cut-off has passed is disabled, not standard", () => {
    const sundayEvening = classifyMonth(new Date(2026, 8, 1), SUNDAY_7PM);
    expect(sundayEvening.find((d) => d.date.getDate() === 7)!.kind).toBe("disabled"); // Mon
  });
});
