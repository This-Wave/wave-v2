// Defaults only — the source of truth at runtime is the `platform_config` table.
export const DEFAULT_DELIVERY_FEE_GHS = 50.0;
export const DEFAULT_SPECIAL_ORDER_SURCHARGE_PCT = 30;
export const DEFAULT_LOYALTY_DISCOUNT_PCT = 20;
export const DEFAULT_LOYALTY_THRESHOLD = 6;

/**
 * How many verified shops a campus should have before Buy for me is worth
 * opening. Only a prompt in the admin — nothing opens by itself, because
 * "enough shops" is a judgement about which shops, not just how many.
 */
export const DEFAULT_BUY_FOR_ME_MIN_SHOPS = 8;
export const DEFAULT_SPECIAL_ORDER_LEAD_HOURS = 24;

/**
 * Ceiling on the goods total a rider may record for a suggested-shop order.
 *
 * A `shop_pickup` is charged twice: the delivery fee up front, then whatever the
 * rider says they paid at the till — and that second charge is taken from the
 * student automatically. The only guard used to be a GHS 10,000 per-unit cap in
 * the Zod schema, which across a 20-line basket permits a charge in the
 * millions. One mistyped amount is a real charge to a student's MoMo wallet.
 *
 * GHS 1,000 is 50x the base delivery fee — generous for a campus errand, and
 * far below anything that could be a typo or a fraud. Overridable at runtime via
 * the `goods_cost_max_ghs` row in `platform_config` (review 11-campus, M2).
 */
export const DEFAULT_GOODS_COST_MAX_GHS = 1000;

/**
 * The rider's share of the delivery fee on a completed delivery, as a percent.
 *
 * Wave's revenue is the delivery fee (`Wave_Technical_Document.md` §"Paystack
 * revenue from delivery fees covers all scaling costs"), so the rest of this is
 * the margin. 80% of the GHS 20 base fee is GHS 16 to the rider, GHS 4 to Wave,
 * which roughly covers the Paystack cut and leaves a little over. Set on
 * 2026-08-25 by the owner; change it in admin → Config (`rider_earning_pct`),
 * no deploy needed.
 *
 * Applied to `order.deliveryFee` — the standard fee — and deliberately not to
 * the adjusted total: a student's loyalty discount is Wave's cost to bear, not
 * a pay cut for the rider who ran the same errand, and the special-order
 * surcharge is Wave's charge for scheduling outside a Wave day. Both are
 * revisitable, but only by changing this on purpose.
 */
export const DEFAULT_RIDER_EARNING_PCT = 80;

/**
 * Riders who are students of the campus, and riders hired from outside it.
 *
 * They are paid at separate rates, verify with different documents, and may
 * deliver to different checkpoints — so the distinction is a stored fact, never
 * inferred from whether a rider happened to type a student ID.
 */
export const RIDER_TYPES = ["student", "external"] as const;
export type RiderType = (typeof RIDER_TYPES)[number];

/**
 * Per-type pay, both starting at the single rate they replace.
 *
 * Deliberately identical to `DEFAULT_RIDER_EARNING_PCT` on day one: splitting
 * the setting is a structural change, and changing what anyone is paid at the
 * same time would hide one inside the other. Tune them in admin → Config
 * (`rider_earning_pct_student`, `rider_earning_pct_external`), no deploy.
 *
 * The rate actually used is written onto the `rider_earnings` row, so editing
 * these never rewrites the basis of a delivery that already happened.
 */
export const DEFAULT_RIDER_EARNING_PCT_BY_TYPE: Record<RiderType, number> = {
  student: DEFAULT_RIDER_EARNING_PCT,
  external: DEFAULT_RIDER_EARNING_PCT,
};

/** The config key holding each type's rate. */
export const RIDER_EARNING_PCT_KEY: Record<RiderType, string> = {
  student: "rider_earning_pct_student",
  external: "rider_earning_pct_external",
};

/**
 * Which identity documents each kind of rider may verify with.
 *
 * A student rider must produce a student ID — that document is the proof of the
 * claim, and without it "I'm a student" decides their pay and their access on
 * their own say-so. An external rider may not use one: a student ID from a
 * non-student identifies nobody.
 */
export const ALLOWED_ID_TYPES_BY_RIDER_TYPE: Record<RiderType, readonly string[]> = {
  student: ["student_id"],
  external: ["ghana_card", "passport"],
};

export const STANDARD_DELIVERY_DAYS = [
  "sunday",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
] as const;

export const PROFILE_ROLES = ["student", "rider", "shop_owner", "admin"] as const;
export type ProfileRole = (typeof PROFILE_ROLES)[number];

/** Roles a user may pick at self-serve signup — never `admin`. */
export const SELF_SERVE_PROFILE_ROLES = ["student", "rider", "shop_owner"] as const;
export type SelfServeProfileRole = (typeof SELF_SERVE_PROFILE_ROLES)[number];

export const PRODUCT_STATUSES = ["active", "out_of_stock", "not_serving"] as const;
export type ProductStatus = (typeof PRODUCT_STATUSES)[number];

export const ORDER_STATUSES = [
  "pending",
  "payment_pending",
  "confirmed",
  "rider_assigned",
  "en_route",
  "at_checkpoint",
  "delivered",
  "cancelled",
  "refunded",
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const ORDER_TYPES = ["buy_for_me", "pickup", "shop_pickup"] as const;
export type OrderType = (typeof ORDER_TYPES)[number];

export const SUGGESTION_STATUSES = ["pending", "onboarded", "rejected"] as const;
export type SuggestionStatus = (typeof SUGGESTION_STATUSES)[number];

/** A basket can't be unbounded — this is a campus runner on a motorbike. */
export const MAX_ORDER_ITEMS = 20;
export const MAX_ITEM_QUANTITY = 20;

/**
 * Collapses a shop name to its ranking key: lowercase, punctuation stripped,
 * whitespace collapsed. "MELCOM Berekuso!" and "melcom  berekuso" are one place.
 *
 * Lives in shared because the API normalizes on write and the admin dashboard
 * groups on the result — if the two ever disagreed, the demand ranking would
 * silently split one shop across several rows.
 */
export function normalizeShopName(name: string): string {
  return (
    name
      .toLowerCase()
      .normalize("NFKD")
      // Punctuation becomes a SPACE, not nothing. Deleting it would make
      // "Melcom-Berekuso" normalize to "melcomberekuso", which fails to match
      // the "Melcom Berekuso" everyone else types — and a hyphen is one of the
      // commonest ways people write a shop and its town together.
      .replace(/[^\p{L}\p{N}\s]/gu, " ")
      .replace(/\s+/g, " ")
      .trim()
  );
}

// `special` stays accepted so a client built before 2026-11-04 (when every day
// became a delivery day) can still place an order; the server stores the real
// weekday instead and charges no surcharge.
export const DELIVERY_DAYS = [
  "sunday",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "special",
] as const;
export type DeliveryDay = (typeof DELIVERY_DAYS)[number];


/**
 * How far a student is from the loyalty discount.
 *
 * Lives here rather than in the app because the discount is the API's decision
 * — `estimateOrderTotal` only mirrors it — and a progress line that disagreed
 * with the discount actually applied would be worse than showing nothing.
 *
 * `remaining` is 0 once earned, and the caller decides whether to say so.
 */
export function loyaltyProgress(
  stamps: number,
  threshold: number = DEFAULT_LOYALTY_THRESHOLD,
  discountPct: number = DEFAULT_LOYALTY_DISCOUNT_PCT,
): { earned: boolean; completed: number; threshold: number; remaining: number; discountPct: number } {
  // `completed` is stamps toward the next reward, not lifetime deliveries. The
  // discount became one-shot on 2026-09-23: a full card is spent on the next
  // order and the stamps reset, so this number goes down as well as up.
  const completed = Math.max(0, Math.floor(stamps));
  const earned = completed >= threshold;
  return {
    earned,
    completed,
    threshold,
    remaining: earned ? 0 : threshold - completed,
    discountPct,
  };
}

/** The one sentence both the profile and the review screen show. */
export function loyaltyProgressLabel(progress: ReturnType<typeof loyaltyProgress>): string {
  if (progress.earned) {
    // "every order" was true while the discount was permanent. It is one order
    // now, and promising more than that in the place a student reads it is the
    // kind of copy that turns into a support message.
    return `Reward ready — ${progress.discountPct}% off your next delivery fee.`;
  }
  const n = progress.remaining;
  return `${n} more ${n === 1 ? "delivery" : "deliveries"} for ${progress.discountPct}% off delivery.`;
}

/**
 * The launch code: off the delivery fee of a student's first paid order.
 * The percentage lives in platform_config (`promo_first_order_pct`, 0 = off).
 */
export const FIRST_ORDER_PROMO_CODE = "HELLOHILL";
export const DEFAULT_FIRST_ORDER_PROMO_PCT = 25;

/** Codes are typed by people: case and spaces don't matter. */
export function normalizePromoCode(raw: string): string {
  return raw.replace(/\s+/g, "").toUpperCase();
}

/**
 * The zone code of the Wave warehouse pickup point (owner, 2026-12-09). The
 * sender brings the parcel to the warehouse, so the app skips the building,
 * floor, landmark and handover questions and shows its address instead.
 */
export const WAREHOUSE_ZONE_CODE = "W";
