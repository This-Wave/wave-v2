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
  defaultPrice: number;
}

export const SIZE_INFO: readonly SizeInfo[] = [
  { key: "ripple", label: "Small", defaultPrice: 65 },
  { key: "wave", label: "Medium", defaultPrice: 80 },
  { key: "swell", label: "Large", defaultPrice: 110 },
  { key: "tide", label: "Extra large", defaultPrice: 185 },
];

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
