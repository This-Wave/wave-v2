/**
 * Standard and Priority delivery (owner, 2026-12-09, "Ashesi Campus Delivery:
 * Pricing and Delivery Management Requirements").
 *
 * - Standard: runs on fixed days (Monday, Wednesday and Saturday), fixed price by size,
 *   orders grouped into one shipment per run.
 * - Priority: the other days, priced by hand. The customer accepts a quote
 *   before anything is charged or dispatched.
 *
 * Days, cut-off, Uno rates, handling and margin are platform_config settings;
 * the constants here are only the fallback for an unseeded row.
 */

export const DELIVERY_CATEGORIES = ["standard", "priority"] as const;
export type DeliveryCategory = (typeof DELIVERY_CATEGORIES)[number];

export const QUOTE_STATUSES = ["requested", "quoted", "accepted", "declined", "expired"] as const;
export type QuoteStatus = (typeof QUOTE_STATUSES)[number];

export const SHIPMENT_STATUSES = ["planned", "in_transit", "arrived", "closed"] as const;
export type ShipmentStatus = (typeof SHIPMENT_STATUSES)[number];

export const ALLOCATION_METHODS = ["weight", "size", "equal"] as const;
export type AllocationMethod = (typeof ALLOCATION_METHODS)[number];

/** Where a parcel is on its way; each step is a timestamp on the order. */
export const LOGISTICS_STAGES = ["picked_up", "at_hq", "on_campus"] as const;
export type LogisticsStage = (typeof LOGISTICS_STAGES)[number];

/** Merchants a student can ship to our Accra address themselves. */
export const MERCHANTS = ["shein"] as const;
export type Merchant = (typeof MERCHANTS)[number];

/** `Date#getDay` numbers. */
export const DEFAULT_STANDARD_DAYS: readonly number[] = [1, 3, 6];
/** Standard ordering closes at this hour on the day BEFORE a run. */
export const DEFAULT_STANDARD_CUTOFF_HOUR = 18;
export const DEFAULT_HANDLING_COST_GHS = 0;
export const DEFAULT_TARGET_MARGIN_PCT = 20;
/** How long a sent quote holds before the student must ask again. */
export const QUOTE_TTL_HOURS = 24;

export interface ScheduleConfig {
  standardDays: readonly number[];
  cutoffHour: number;
}

export const DEFAULT_SCHEDULE: ScheduleConfig = {
  standardDays: DEFAULT_STANDARD_DAYS,
  cutoffHour: DEFAULT_STANDARD_CUTOFF_HOUR,
};

/** Priority runs on every day that is not a Standard day. */
export function priorityDays(cfg: ScheduleConfig = DEFAULT_SCHEDULE): number[] {
  return [0, 1, 2, 3, 4, 5, 6].filter((d) => !cfg.standardDays.includes(d));
}

const utcDay = (d: Date) => Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());

/**
 * When Standard ordering for the run on `runDay` closes: `cutoffHour` on the
 * day before (UTC, which is Ghana time).
 */
export function standardCutoff(runDay: Date, cfg: ScheduleConfig = DEFAULT_SCHEDULE): Date {
  return new Date(utcDay(runDay) - 24 * 3600_000 + cfg.cutoffHour * 3600_000);
}

/** Is `day` a Standard run that is still open for orders at `now`? */
export function isStandardRunOpen(day: Date, now: Date = new Date(), cfg: ScheduleConfig = DEFAULT_SCHEDULE): boolean {
  return cfg.standardDays.includes(day.getUTCDay()) && now.getTime() < standardCutoff(day, cfg).getTime();
}

/** The next `count` Standard runs still open at `now`, as UTC midnights. */
export function upcomingStandardRuns(now: Date = new Date(), count = 2, cfg: ScheduleConfig = DEFAULT_SCHEDULE): Date[] {
  const out: Date[] = [];
  for (let i = 0; out.length < count && i < 30; i++) {
    const d = new Date(utcDay(now) + i * 86400_000);
    if (isStandardRunOpen(d, now, cfg)) out.push(d);
  }
  return out;
}

/**
 * Priority days a student can ask for, from today: any non-Standard day.
 * Availability is confirmed by the quote, not here.
 */
export function upcomingPriorityDays(now: Date = new Date(), count = 5, cfg: ScheduleConfig = DEFAULT_SCHEDULE): Date[] {
  const pd = priorityDays(cfg);
  const out: Date[] = [];
  for (let i = 0; out.length < count && i < 30; i++) {
    const d = new Date(utcDay(now) + i * 86400_000);
    if (pd.includes(d.getUTCDay())) out.push(d);
  }
  return out;
}

export function isPriorityDayOk(day: Date, now: Date = new Date(), cfg: ScheduleConfig = DEFAULT_SCHEDULE): boolean {
  return priorityDays(cfg).includes(day.getUTCDay()) && utcDay(day) >= utcDay(now);
}

// --- money ----------------------------------------------------------------

const cents = (n: number) => Math.round(n * 100) / 100;

export interface AllocationInput {
  id: string;
  /** Measured weight; null when not weighed yet. */
  weightKg: number | null;
  /** Size key, for the "size" method and as a stand-in weight. */
  size: string | null;
}

/**
 * Split one shipment invoice across its orders. It is ONE charge for the whole
 * consolidated load (owner rule 2: never a per-package charge), so the shares
 * always add up to the invoice exactly; rounding is settled on the largest share.
 *
 * - weight: by measured kg; an unweighed parcel counts as its size's maximum.
 * - size:   by each size's maximum kg (a quick split before weighing).
 * - equal:  the same share each.
 */
export function allocateInvoice(
  invoice: number,
  orders: readonly AllocationInput[],
  method: AllocationMethod,
  maxKgBySize: Readonly<Record<string, number>>,
): Record<string, number> {
  if (orders.length === 0) return {};
  const fallbackKg = (o: AllocationInput) => maxKgBySize[o.size ?? ""] ?? 1;
  const weights = orders.map((o) =>
    method === "equal" ? 1 : method === "size" ? fallbackKg(o) : (o.weightKg && o.weightKg > 0 ? o.weightKg : fallbackKg(o)),
  );
  const total = weights.reduce((a, b) => a + b, 0) || orders.length;
  const shares = weights.map((w) => cents((invoice * w) / total));
  const diff = cents(invoice - shares.reduce((a, b) => a + b, 0));
  const biggest = weights.indexOf(Math.max(...weights));
  shares[biggest] = cents(shares[biggest]! + diff);
  return Object.fromEntries(orders.map((o, i) => [o.id, shares[i]!]));
}

export interface OrderEconomics {
  revenue: number;
  unoPickup: number;
  transport: number;
  handling: number;
  cost: number;
  profit: number;
  /** Profit as a % of revenue; null when there is no revenue. */
  marginPct: number | null;
}

export function orderEconomics(args: { revenue: number; unoPickup?: number | null; transport?: number | null; handling?: number | null }): OrderEconomics {
  const unoPickup = cents(args.unoPickup ?? 0);
  const transport = cents(args.transport ?? 0);
  const handling = cents(args.handling ?? 0);
  const cost = cents(unoPickup + transport + handling);
  const revenue = cents(args.revenue);
  const profit = cents(revenue - cost);
  return { revenue, unoPickup, transport, handling, cost, profit, marginPct: revenue > 0 ? cents((profit / revenue) * 100) : null };
}

/** The lowest price that covers `cost` and keeps `marginPct` of the price as profit. */
export function minimumPrice(cost: number, marginPct: number): number {
  if (marginPct >= 100) return Infinity;
  return Math.ceil((cost / (1 - marginPct / 100)) * 100) / 100;
}

/** Does `price` cover `cost` with at least `marginPct` margin? */
export function coversMargin(price: number, cost: number, marginPct: number): boolean {
  return price > 0 && price + 1e-9 >= minimumPrice(cost, marginPct);
}

/** Sum economics across orders (a shipment, a category, a period). */
export function sumEconomics(rows: readonly OrderEconomics[]): OrderEconomics {
  return orderEconomics({
    revenue: rows.reduce((a, r) => a + r.revenue, 0),
    unoPickup: rows.reduce((a, r) => a + r.unoPickup, 0),
    transport: rows.reduce((a, r) => a + r.transport, 0),
    handling: rows.reduce((a, r) => a + r.handling, 0),
  });
}

/** `standard_days_mask` → day numbers. */
export function daysFromMask(mask: number | null | undefined): number[] {
  if (!mask || mask < 1) return [...DEFAULT_STANDARD_DAYS];
  return [0, 1, 2, 3, 4, 5, 6].filter((d) => (mask & (1 << d)) !== 0);
}

export function maskFromDays(days: readonly number[]): number {
  return days.reduce((m, d) => m | (1 << d), 0);
}

export const DEFAULT_STANDARD_DAYS_MASK = maskFromDays(DEFAULT_STANDARD_DAYS);
