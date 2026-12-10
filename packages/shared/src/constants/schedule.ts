/**
 * The Wave schedule — the one implementation.
 *
 * This used to live only in `apps/mobile/src/lib/pricing.ts`, which was fine
 * while nothing else needed it. The cutoff reminder is a server job, and a
 * reminder that fires at a different moment than the countdown the student is
 * looking at would be worse than no reminder at all. So the schedule moved
 * here and the app re-exports it.
 *
 * **Timezone.** Every function works in the host's local time. Ghana is UTC+0
 * with no daylight saving, and Render runs UTC, so "noon" is the same noon in
 * both places. That is a real assumption rather than an accident: if Wave ever
 * runs somewhere east or west of Accra, these need a zone passed in.
 */

/**
 * Standard ordering closes at this hour (local, 24h) on the evening BEFORE a
 * run (owner, 2026-12-09: Standard runs Monday, Wednesday and Saturday). Was noon on the
 * day itself while Wave delivered every day. The live values are settings
 * (`standard_cutoff_hour`, `standard_days_mask`); these are their defaults and
 * what the app shows until /pricing answers.
 */
export const CUTOFF_HOUR = 18;

/**
 * Standard run days, as `Date#getDay` numbers: Monday, Wednesday and Saturday. Every
 * other day is a Priority day, priced by quote.
 */
export const RUN_DAYS: readonly number[] = [1, 3, 6];

const DAY_ENUM = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"] as const;

export function deliveryDayOf(date: Date): (typeof DAY_ENUM)[number] {
  return DAY_ENUM[date.getDay()] ?? "sunday";
}

/** When ordering for this run day closes: CUTOFF_HOUR on the day before (local). */
export function runCutoff(day: Date): Date {
  const c = new Date(day);
  c.setHours(0, 0, 0, 0);
  c.setDate(c.getDate() - 1);
  c.setHours(CUTOFF_HOUR, 0, 0, 0);
  return c;
}

/** True when a day is in the past, or ordering for it has closed (UTC, for the API). */
export function isDayClosed(day: Date, now: Date = new Date()): boolean {
  const dayUtc = Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate());
  const todayUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  if (dayUtc < todayUtc) return true;
  return now.getTime() >= dayUtc - 86_400_000 + CUTOFF_HOUR * 3_600_000;
}

/** The cutoff of the next run still open for orders. */
export function nextRunCutoff(now: Date = new Date()): Date {
  for (let offset = 0; offset < 21; offset++) {
    const candidate = new Date(now);
    candidate.setHours(0, 0, 0, 0);
    candidate.setDate(candidate.getDate() + offset);
    const cutoff = runCutoff(candidate);
    if (RUN_DAYS.includes(candidate.getDay()) && cutoff.getTime() > now.getTime()) return cutoff;
  }
  return now;
}

/** Has ordering for tomorrow's run closed? False when tomorrow isn't a run day. */
export function isCutoffPassedToday(now: Date = new Date()): boolean {
  const tomorrow = new Date(now);
  tomorrow.setHours(0, 0, 0, 0);
  tomorrow.setDate(tomorrow.getDate() + 1);
  return RUN_DAYS.includes(tomorrow.getDay()) && now.getHours() >= CUTOFF_HOUR;
}

/** The next `count` Standard runs still open for orders, at local midnight. */
export function upcomingRunDays(now: Date = new Date(), count = 2): Date[] {
  const results: Date[] = [];
  for (let offset = 0; results.length < count && offset < 60; offset++) {
    const candidate = new Date(now);
    candidate.setHours(0, 0, 0, 0);
    candidate.setDate(candidate.getDate() + offset);
    if (RUN_DAYS.includes(candidate.getDay()) && runCutoff(candidate).getTime() > now.getTime()) {
      results.push(candidate);
    }
  }
  return results;
}

export function msUntilCutoff(now: Date = new Date()): number {
  return nextRunCutoff(now).getTime() - now.getTime();
}
