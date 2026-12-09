import { z } from "zod";
import { PROFILE_ROLES, RIDER_TYPES, SELF_SERVE_PROFILE_ROLES } from "../constants/platform";
import { HQ_STAFF_ROLES, type StaffRole } from "../constants/staff";

/**
 * Every `platform_config` key the platform actually reads, with the range its
 * value has to fall in.
 *
 * The schema used to be `{ key: string, value: string }` — any key, any string.
 * Every consumer then does `Number(row.value)`, so one typo in the admin form
 * (`delivery_fee_base = "20 GHS"`) yields `NaN`, and `NaN` propagates silently
 * through `calculateOrderTotal` into `totalAmount`. The student sees a broken
 * checkout and Paystack replies "Invalid Amount Sent"; nothing anywhere names
 * the field that did it. Every one of these is money or eligibility, so the
 * validation belongs at the edge, before the row is written.
 *
 * `max` values are sanity ceilings, not policy — they exist to catch a slipped
 * decimal point, not to express what Wave would charge.
 */
export const PLATFORM_CONFIG_KEYS = {
  delivery_fee_base: { min: 0, max: 500, integer: false, label: "Base delivery fee (GH₵)" },
  special_order_surcharge_pct: { min: 0, max: 200, integer: false, label: "Special order surcharge (%)" },
  loyalty_discount_pct: { min: 0, max: 100, integer: false, label: "Loyalty discount (%)" },
  loyalty_threshold: { min: 1, max: 1000, integer: true, label: "Deliveries before the discount" },
  special_order_lead_hours: { min: 0, max: 720, integer: true, label: "Special order lead time (hours)" },
  goods_cost_max_ghs: { min: 0, max: 100000, integer: false, label: "Max goods total (GH₵)" },
  // Kept so an existing row and any old client stay valid, but nothing reads it
  // for a payout any more — `rider_earning_pct_student` / `_external` do.
  rider_earning_pct: { min: 0, max: 100, integer: false, label: "Rider share — legacy, unused (%)" },
  rider_earning_pct_student: { min: 0, max: 100, integer: false, label: "Student rider share of the delivery fee (%)" },
  rider_earning_pct_external: { min: 0, max: 100, integer: false, label: "External rider share of the delivery fee (%)" },
  buy_for_me_min_shops: { min: 0, max: 500, integer: true, label: "Shops needed before Buy for me opens" },
  size_price_ripple: { min: 0, max: 1000, integer: false, label: "Small size price (GH₵)" },
  size_price_wave: { min: 0, max: 1000, integer: false, label: "Medium size price (GH₵)" },
  size_price_swell: { min: 0, max: 1000, integer: false, label: "Large size price (GH₵)" },
  size_price_tide: { min: 0, max: 1000, integer: false, label: "Extra large size price (GH₵)" },
  // 0 turns the first-order code off.
  promo_first_order_pct: { min: 0, max: 100, integer: false, label: "First-order code discount on delivery (%)" },
  // Standard / Priority model (owner, 2026-12-09). Uno's seller → HQ pickup
  // rate per size; the HQ → Ashesi leg is an invoice per shipment, never a setting.
  uno_pickup_ripple: { min: 0, max: 1000, integer: false, label: "Uno pickup, Small (GH₵)" },
  uno_pickup_wave: { min: 0, max: 1000, integer: false, label: "Uno pickup, Medium (GH₵)" },
  uno_pickup_swell: { min: 0, max: 1000, integer: false, label: "Uno pickup, Large (GH₵)" },
  uno_pickup_tide: { min: 0, max: 1000, integer: false, label: "Uno pickup, Extra large (GH₵)" },
  handling_cost_per_order: { min: 0, max: 1000, integer: false, label: "Handling and running cost per order (GH₵)" },
  target_margin_pct: { min: 0, max: 95, integer: false, label: "Target profit margin (%)" },
  // Bit d set = Date#getDay() d is a Standard day. Monday + Wednesday + Saturday = 2 + 8 + 64 = 74.
  standard_days_mask: { min: 1, max: 127, integer: true, label: "Standard delivery days" },
  standard_cutoff_hour: { min: 0, max: 23, integer: true, label: "Standard cut-off (hour, the day before)" },
} as const;

export type PlatformConfigKey = keyof typeof PLATFORM_CONFIG_KEYS;

export const updateConfigSchema = z
  .object({
    key: z.string().min(1),
    value: z.string().min(1),
  })
  .superRefine((input, ctx) => {
    const spec = PLATFORM_CONFIG_KEYS[input.key as PlatformConfigKey];
    if (!spec) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["key"],
        message: `Unknown setting. Valid keys: ${Object.keys(PLATFORM_CONFIG_KEYS).join(", ")}`,
      });
      return;
    }
    // `Number("")` is 0 and `Number(" 5 ")` is 5, so test the trimmed string for
    // emptiness first and let Number handle the rest.
    const trimmed = input.value.trim();
    const parsed = trimmed === "" ? Number.NaN : Number(trimmed);
    if (!Number.isFinite(parsed)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["value"],
        message: `${spec.label} must be a number`,
      });
      return;
    }
    if (spec.integer && !Number.isInteger(parsed)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["value"],
        message: `${spec.label} must be a whole number`,
      });
      return;
    }
    if (parsed < spec.min || parsed > spec.max) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["value"],
        message: `${spec.label} must be between ${spec.min} and ${spec.max}`,
      });
    }
  });
export type UpdateConfigInput = z.infer<typeof updateConfigSchema>;

export const refundOrderSchema = z.object({
  reason: z.string().min(1).max(500),
});
export type RefundOrderInput = z.infer<typeof refundOrderSchema>;

/**
 * Role reassignment. This is how a verified student becomes a rider, so it is
 * the one admin action that can widen someone's access — it is deliberately a
 * separate endpoint from the general profile update rather than a writable
 * field, so it can never be set by accident from a normal edit.
 */
export const updateUserRoleSchema = z.object({
  role: z.enum(PROFILE_ROLES),
});
export type UpdateUserRoleInput = z.infer<typeof updateUserRoleSchema>;

export const updateUserStatusSchema = z.object({
  isActive: z.boolean(),
});
export type UpdateUserStatusInput = z.infer<typeof updateUserStatusSchema>;

/** Admins create shops on an owner's behalf, so ownerId is explicit here. */
export const adminCreateShopSchema = z.object({
  ownerId: z.string().uuid(),
  universityId: z.string().uuid(),
  name: z.string().min(1).max(120),
  category: z.string().min(1).max(60),
  description: z.string().max(1000).optional(),
  phone: z.string().min(9).max(15).optional(),
  locationText: z.string().max(255).optional(),
});
export type AdminCreateShopInput = z.infer<typeof adminCreateShopSchema>;

export const adminUpdateShopSchema = z
  .object({
    name: z.string().min(1).max(120),
    category: z.string().min(1).max(60),
    description: z.string().max(1000),
    phone: z.string().min(9).max(15),
    locationText: z.string().max(255),
    isActive: z.boolean(),
    isVerified: z.boolean(),
  })
  .partial();
export type AdminUpdateShopInput = z.infer<typeof adminUpdateShopSchema>;

/**
 * An admin moving a rider between student and external.
 *
 * The rider cannot do this themselves — `updateProfileSchema` is `.strict()`
 * and omits `riderType`, the same treatment `role` and `isVerified` get. Someone
 * able to set their own type could pick whichever one pays better or asks for
 * the weaker document. The case this exists for is a student graduating.
 */
export const setRiderTypeSchema = z.object({
  riderType: z.enum(RIDER_TYPES),
});
export type SetRiderTypeInput = z.infer<typeof setRiderTypeSchema>;

/**
 * An admin closing a delivery that cannot be closed any other way.
 *
 * The last resort when the PIN never arrived and the student cannot confirm —
 * a lost phone, a dead battery, a number that stopped receiving SMS. The reason
 * is required and deliberately long enough to be a sentence: this is the one
 * route that marks goods handed over on nothing but an admin's word, so the
 * record of why has to be worth reading months later.
 */
export const forceDeliverSchema = z.object({
  reason: z.string().min(10).max(500),
});
export type ForceDeliverInput = z.infer<typeof forceDeliverSchema>;

// --- Staff ------------------------------------------------------------------

/** HQ roles only. A campus admin needs a university too, so they have their own schema. */
const hqRole = z.enum(HQ_STAFF_ROLES as unknown as [StaffRole, ...StaffRole[]], {
  errorMap: () => ({ message: "Choose an HQ role. Campus admins are added on the Campus admins page." }),
});

export const addStaffSchema = z
  .object({
    /** Anything a person would type: 024…, 24…, +233…, with spaces. */
    phone: z.string().trim().min(9, "Enter the person's phone number").max(20),
    staffRole: hqRole,
  })
  .strict();
export type AddStaffInput = z.infer<typeof addStaffSchema>;

export const changeStaffRoleSchema = z.object({ staffRole: hqRole }).strict();

export const addCampusAdminSchema = z
  .object({
    phone: z.string().trim().min(9, "Enter the person's phone number").max(20),
    universityId: z.string().uuid("Choose a university"),
  })
  .strict();

export const requestRefundSchema = z
  .object({
    orderId: z.string().uuid(),
    reason: z.string().trim().min(5, "Say why this order should be refunded").max(500),
  })
  .strict();

export const decideRefundSchema = z
  .object({
    decision: z.enum(["approve", "reject"]),
    /** Shown to the campus admin who asked. Required when rejecting. */
    note: z.string().trim().max(300).optional(),
  })
  .strict()
  .refine((v) => v.decision === "approve" || (v.note && v.note.length > 0), {
    message: "Say why the refund is being turned down",
    path: ["note"],
  });

export const removeStaffSchema = z
  .object({
    /** What the person goes back to being. Staff hold no student or rider role meanwhile. */
    revertTo: z.enum(SELF_SERVE_PROFILE_ROLES),
  })
  .strict();

// --- Beta programme -----------------------------------------------------------

export const applyForBetaSchema = z
  .object({
    reason: z.string().trim().max(500, "Keep it under 500 characters").optional(),
  })
  .strict();

export const betaFeedbackSchema = z
  .object({
    message: z.string().trim().min(3, "Tell us a little more").max(2000),
    screen: z.string().trim().max(80).optional(),
    appVersion: z.string().trim().max(40).optional(),
  })
  .strict();

export const reviewBetaSchema = z
  .object({
    decision: z.enum(["approve", "reject", "revoke"]),
    /** Shown to the applicant when rejected or revoked. */
    note: z.string().trim().max(300).optional(),
  })
  .strict();
