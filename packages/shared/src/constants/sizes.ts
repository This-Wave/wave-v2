/**
 * Package sizes (owner 2026-12-07, Ashesi price list): Small, Medium, Large,
 * Extra large. The keys are the older names (ripple, wave, swell, tide), kept
 * so stored orders and cached apps still match; only the labels changed.
 * Price = the size's price; there is no zone add-on since 2026-12-07. Prices
 * live in platform_config (`size_price_<key>`); these are only the fallback
 * for an unseeded row.
 */
export const PACKAGE_SIZES = ["ripple", "wave", "swell", "tide"] as const;
export type PackageSize = (typeof PACKAGE_SIZES)[number];

export interface SizeInfo {
  key: PackageSize;
  label: string;
  /** The box's name on the Ashesi price list (owner, 2026-12-09). */
  nickname: string;
  /** Length × width × height, cm. */
  dims: string;
  maxKg: number;
  defaultPrice: number;
  /** Uno's published Extension pickup rate (seller → Uno HQ); a fallback for `uno_pickup_<key>`. */
  defaultUnoPickup: number;
}

export const SIZE_INFO: readonly SizeInfo[] = [
  { key: "ripple", label: "Small", nickname: "Pouch", dims: "21 × 19 × 15 cm", maxKg: 3, defaultPrice: 65, defaultUnoPickup: 50 },
  { key: "wave", label: "Medium", nickname: "Cute Box", dims: "34 × 21 × 19 cm", maxKg: 8, defaultPrice: 80, defaultUnoPickup: 60 },
  { key: "swell", label: "Large", nickname: "Biggy", dims: "48 × 40 × 34 cm", maxKg: 15, defaultPrice: 110, defaultUnoPickup: 75 },
  { key: "tide", label: "Extra large", nickname: "Large Box", dims: "64 × 48 × 40 cm", maxKg: 20, defaultPrice: 185, defaultUnoPickup: 150 },
];

/**
 * Bigger or heavier than Extra large. Never has a fixed price: like Priority,
 * it is quoted by hand (owner, 2026-12-09).
 */
export const BULKY_SIZE = "bulky" as const;

export function unoPickupConfigKey(size: PackageSize): `uno_pickup_${PackageSize}` {
  return `uno_pickup_${size}`;
}

/**
 * Keys used for a few hours on 2026-11-27 (small / medium / large). An app
 * bundle cached on a phone can still send them, so the API maps them back
 * rather than refusing the order. They line up with today's labels.
 */
export const LEGACY_SIZE_NAMES: Record<string, PackageSize> = {
  small: "ripple",
  medium: "wave",
  large: "swell",
};

export function sizeConfigKey(size: PackageSize): `size_price_${PackageSize}` {
  return `size_price_${size}`;
}

/**
 * The one delivery-fee rule. `sizePrice` is null when the order has no size
 * (an older app, or a suggested-shop order): the base fee stands in, which is
 * what every order cost before sizes existed. No zone pricing since
 * 2026-12-07: where the parcel is collected does not change the fee.
 */
export function deliveryFeeFor(args: { sizePrice: number | null; baseFee: number }): number {
  return Math.round((args.sizePrice ?? args.baseFee) * 100) / 100;
}
