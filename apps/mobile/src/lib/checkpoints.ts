import { useQuery } from "@tanstack/react-query";
import { api } from "./api";
import type { Checkpoint, University } from "../types";

export function useUniversities() {
  return useQuery({
    queryKey: ["universities"],
    queryFn: async () => {
      const { data } = await api.get<{ universities: University[] }>("/universities");
      return data.universities;
    },
  });
}

/**
 * Every checkpoint on the campus: campus drop-offs and the Accra zone pickup
 * points. Only a pickup's "Collect from" wants both; everything that picks a
 * destination wants `useDropoffPoints`.
 */
export function useCheckpoints(universityId: string | undefined) {
  return useQuery({
    queryKey: ["checkpoints", universityId],
    queryFn: async () => {
      const { data } = await api.get<{ checkpoints: Checkpoint[] }>(`/universities/${universityId}/checkpoints`);
      return data.checkpoints;
    },
    enabled: !!universityId,
  });
}

/** Campus checkpoints only — the places a delivery can end. */
export function useDropoffPoints(universityId: string | undefined) {
  const query = useCheckpoints(universityId);
  return { ...query, data: query.data?.filter((c) => !c.zone) };
}

/**
 * The delivery fee a pickup will be charged: the size's price, or the base fee
 * without one. No zone pricing since 2026-12-07. Display only — the API decides.
 */
export function pickupFeeFor(baseFee: number, sizePrice?: number | null): number {
  return sizePrice ?? baseFee;
}

export interface SizePrice {
  key: "ripple" | "wave" | "swell" | "tide";
  label: string;
  price: number;
  /** Since 2026-12-09: the box's nickname, outside size and weight limit. */
  nickname?: string;
  dims?: string;
  maxKg?: number;
}

/** Standard days (fixed prices) and the cut-off; every other day is Priority. */
export interface DeliverySchedule {
  standardDays: number[];
  cutoffHour: number;
  priorityDays: number[];
}

/** Package sizes and their prices (GET /pricing). */
export function usePricing() {
  return useQuery({
    queryKey: ["pricing"],
    queryFn: async () => {
      const { data } = await api.get<{ baseFee: number; sizes: SizePrice[]; schedule?: DeliverySchedule }>("/pricing");
      return data;
    },
    staleTime: 5 * 60_000,
  });
}
