/**
 * Staff roles and what each may do.
 *
 * One role per person, fixed permissions, defined here so that the API's
 * `requirePermission` and the admin dashboard's navigation read the same table.
 * The dashboard hiding a button is a courtesy; the API refusing the request is
 * the rule.
 *
 * `profiles.role = admin` still means "is staff". `profiles.staff_role` says
 * which kind. An admin row with no staff role has no permissions at all — the
 * safe reading of a half-created account.
 */
export const STAFF_ROLES = [
  {
    key: "owner",
    label: "Owner",
    description: "Everything, including adding and removing staff.",
  },
  {
    key: "accountant",
    label: "Accountant",
    description: "Payments, pricing and the money side of orders. Cannot change orders or users.",
  },
  {
    key: "claims_officer",
    label: "Claims officer",
    description: "Disputes and failed orders: issues refunds and closes stuck deliveries.",
  },
  {
    key: "logistics_head",
    label: "Logistics head",
    description: "Riders, verification, checkpoints, and pausing orders when operations need it.",
  },
  {
    key: "support",
    label: "Support / Ops",
    description: "Looks people up, bans and unbans, approves shops and beta testers. No money actions.",
  },
  {
    key: "auditor",
    label: "Auditor",
    description: "Reads everything, including the full audit log. Changes nothing.",
  },
  {
    key: "campus_admin",
    label: "Campus admin",
    description:
      "Runs one university: its orders, riders, shops, checkpoints and beta testers, and can pause ordering there. Refunds go to HQ for approval.",
  },
] as const;

export type StaffRole = (typeof STAFF_ROLES)[number]["key"];

export const STAFF_ROLE_KEYS = STAFF_ROLES.map((r) => r.key) as readonly StaffRole[];

export function isStaffRole(value: unknown): value is StaffRole {
  return typeof value === "string" && (STAFF_ROLE_KEYS as readonly string[]).includes(value);
}

/**
 * The roles that see every university. Everyone else — today only
 * `campus_admin` — is walled to `profiles.admin_university_id`.
 */
export const HQ_STAFF_ROLES = STAFF_ROLE_KEYS.filter((r) => r !== "campus_admin");

export function isCampusRole(role: string | null | undefined): boolean {
  return role === "campus_admin";
}

export function staffRoleLabel(role: string | null | undefined): string {
  return STAFF_ROLES.find((r) => r.key === role)?.label ?? "No staff role";
}

export const PERMISSIONS = [
  "ops.read",
  "pii.read",
  "orders.force_deliver",
  "refunds.issue",
  /** Ask HQ to refund an order; the money only moves on `refunds.approve`. */
  "refunds.request",
  "refunds.approve",
  "payments.read",
  "payments.sweep",
  "config.write",
  "riders.verify",
  "checkpoints.manage",
  "switches.manage",
  "flags.manage",
  "users.ban",
  "users.role",
  "shops.manage",
  "suggestions.manage",
  "beta.review",
  "audit.read_all",
  "staff.manage",
  "campus_admins.manage",
  /** Delivery companies: create them, their roster, their rate, and the company/independent switch. */
  "companies.manage",
  /** Wave's packing point: mark company orders received and ready. */
  "hub.manage",
  /** Who installed the app and turned notifications on, guest visits, business leads. Owner only. */
  "growth.read",
  /** Send SMS and push messages to students from the admin Messages page. Owner only. */
  "messages.send",
  /** Standard shipments: create runs, assign orders, record Uno's invoice, allocate it. */
  "shipments.manage",
  /** Price Priority and bulky orders and send the quote to the student. */
  "quotes.manage",
  /** Approve a price that misses the cost-plus-margin floor; the reason is logged. */
  "finance.override",
] as const;

export type Permission = (typeof PERMISSIONS)[number];

const ALL: readonly Permission[] = PERMISSIONS;

export const ROLE_PERMISSIONS: Readonly<Record<StaffRole, readonly Permission[]>> = {
  owner: ALL,
  accountant: ["ops.read", "payments.read", "payments.sweep", "config.write", "refunds.approve", "shipments.manage", "quotes.manage", "finance.override"],
  claims_officer: ["ops.read", "pii.read", "payments.read", "refunds.issue", "refunds.approve", "orders.force_deliver"],
  logistics_head: [
    "ops.read",
    "pii.read",
    "riders.verify",
    "checkpoints.manage",
    "switches.manage",
    "orders.force_deliver",
    "companies.manage",
    "hub.manage",
    "shipments.manage",
    "quotes.manage",
  ],
  support: [
    "ops.read",
    "pii.read",
    "users.ban",
    "users.role",
    "shops.manage",
    "suggestions.manage",
    "beta.review",
    "campus_admins.manage",
  ],
  auditor: ["ops.read", "pii.read", "payments.read", "audit.read_all"],
  // Everything here applies to their own university only — the API scopes
  // each query to `admin_university_id`. `audit.read_all` is deliberately
  // absent: they read their campus's log, never the whole platform's.
  campus_admin: [
    "ops.read",
    "pii.read",
    "riders.verify",
    "checkpoints.manage",
    "switches.manage",
    "orders.force_deliver",
    "shops.manage",
    "suggestions.manage",
    "beta.review",
    "refunds.request",
    "hub.manage",
  ],
};

export function hasPermission(role: string | null | undefined, permission: Permission): boolean {
  if (!isStaffRole(role)) return false;
  return ROLE_PERMISSIONS[role].includes(permission);
}

export function permissionsFor(role: string | null | undefined): Permission[] {
  return isStaffRole(role) ? [...ROLE_PERMISSIONS[role]] : [];
}
