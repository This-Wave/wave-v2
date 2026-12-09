import type { PrismaClient } from "@prisma/client";
import {
  DEFAULT_HANDLING_COST_GHS,
  DEFAULT_STANDARD_CUTOFF_HOUR,
  DEFAULT_STANDARD_DAYS_MASK,
  DEFAULT_TARGET_MARGIN_PCT,
  SIZE_INFO,
  daysFromMask,
  sizeConfigKey,
  unoPickupConfigKey,
  type ScheduleConfig,
} from "@wave/shared";

export interface DeliveryConfig {
  schedule: ScheduleConfig;
  /** Customer price per size key. */
  sizePrice: Record<string, number>;
  /** Uno seller → HQ pickup rate per size key. */
  unoPickup: Record<string, number>;
  maxKg: Record<string, number>;
  handlingPerOrder: number;
  targetMarginPct: number;
}

/**
 * Every number the Standard / Priority model runs on, from platform_config,
 * with the shared defaults only for a row that has not been seeded.
 */
export async function loadDeliveryConfig(prisma: Pick<PrismaClient, "platformConfig">): Promise<DeliveryConfig> {
  const keys = [
    ...SIZE_INFO.map((s) => sizeConfigKey(s.key)),
    ...SIZE_INFO.map((s) => unoPickupConfigKey(s.key)),
    "handling_cost_per_order",
    "target_margin_pct",
    "standard_days_mask",
    "standard_cutoff_hour",
  ];
  const rows = await prisma.platformConfig.findMany({ where: { key: { in: keys } } });
  const num = (k: string, d: number) => {
    const v = Number(rows.find((r) => r.key === k)?.value);
    return Number.isFinite(v) ? v : d;
  };
  return {
    schedule: {
      standardDays: daysFromMask(num("standard_days_mask", DEFAULT_STANDARD_DAYS_MASK)),
      cutoffHour: num("standard_cutoff_hour", DEFAULT_STANDARD_CUTOFF_HOUR),
    },
    sizePrice: Object.fromEntries(SIZE_INFO.map((s) => [s.key, num(sizeConfigKey(s.key), s.defaultPrice)])),
    unoPickup: Object.fromEntries(SIZE_INFO.map((s) => [s.key, num(unoPickupConfigKey(s.key), s.defaultUnoPickup)])),
    maxKg: Object.fromEntries(SIZE_INFO.map((s) => [s.key, s.maxKg])),
    handlingPerOrder: num("handling_cost_per_order", DEFAULT_HANDLING_COST_GHS),
    targetMarginPct: num("target_margin_pct", DEFAULT_TARGET_MARGIN_PCT),
  };
}
