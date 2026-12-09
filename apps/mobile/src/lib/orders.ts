import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useIsGuest } from "../store/authStore";
import type { CreateOrderInput } from "@wave/shared";
import { recentPickupRoutes } from "@wave/shared";
import { api } from "./api";
import type { Order } from "../types";

/** Paid and not yet handed over: the orders Home lists under "Active delivery". */
export const LIVE_ORDER_STATUSES = ["confirmed", "rider_assigned", "en_route", "at_checkpoint"];

/** The distinct routes this student has sent a package along, newest first. */
export function useRecentPickupRoutes(limit = 3) {
  const { data } = useMyOrders();
  return recentPickupRoutes(data ?? [], limit);
}

export function useMyOrders() {
  const isGuest = useIsGuest();
  return useQuery({
    // A guest has no orders, and asking would only be refused.
    enabled: !isGuest,
    queryKey: ["orders", "my"],
    queryFn: async () => {
      const { data } = await api.get<{ orders: Order[] }>("/orders/my");
      return data.orders;
    },
  });
}

/** Student cancels their own order (refund when already paid). */
export function useCancelOrder() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ orderId, reason }: { orderId: string; reason: string }) => {
      const { data } = await api.patch<{ order: Order; refundIssued: boolean }>(
        `/orders/${orderId}/cancel`,
        { reason },
      );
      return data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["orders"] });
    },
  });
}

/** Accept a Priority price: it becomes the order's total, then the student pays. */
export function useAcceptQuote() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (orderId: string) => {
      const { data } = await api.post<{ order: { id: string; totalAmount: string } }>(`/orders/${orderId}/quote/accept`);
      return data.order;
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["orders"] }),
  });
}

/** Turn a Priority price down: nothing was charged, so the order just closes. */
export function useDeclineQuote() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (orderId: string) => {
      await api.post(`/orders/${orderId}/quote/decline`);
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["orders"] }),
  });
}

export function useOrder(orderId: string | undefined, options?: { poll?: boolean }) {
  return useQuery({
    queryKey: ["orders", orderId],
    queryFn: async () => {
      const { data } = await api.get<{ order: Order }>(`/orders/${orderId}`);
      return data.order;
    },
    enabled: !!orderId,
    refetchInterval: options?.poll ? 5000 : undefined,
  });
}

export function useCreateOrder() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: CreateOrderInput) => {
      const { data } = await api.post<{ order: Order }>("/orders", input);
      return data.order;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["orders"] });
    },
  });
}

/**
 * Fetches the student's delivery PIN for in-app display.
 * Server keeps a bcrypt hash for rider verify + an encrypted copy for this.
 */
export function useDeliveryPin(orderId: string | undefined, options?: { pollUntilReady?: boolean }) {
  return useQuery({
    queryKey: ["orders", orderId, "delivery-pin"],
    queryFn: async () => {
      const { data } = await api.get<{ pin: string }>(`/orders/${orderId}/delivery-pin`);
      return data.pin;
    },
    enabled: !!orderId,
    staleTime: 60_000,
    // Right after pay, webhook may still be confirming — retry briefly.
    retry: options?.pollUntilReady ? 5 : 1,
    retryDelay: 1500,
    refetchInterval: (query) =>
      options?.pollUntilReady && !query.state.data ? 2000 : false,
  });
}

/**
 * Re-issues the delivery PIN, texts it, and returns the digits so the screen
 * can refresh. Throttled to one SMS per order per 60s (429 with wait copy).
 */
export function useResendPin() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (orderId: string) => {
      const { data } = await api.post<{ sent: boolean; pin: string }>(
        `/orders/${orderId}/resend-pin`,
      );
      return data;
    },
    onSuccess: (data, orderId) => {
      queryClient.setQueryData(["orders", orderId, "delivery-pin"], data.pin);
    },
  });
}

/**
 * Close the delivery from the student's side.
 *
 * The delivery PIN arrives by SMS, and SMS on Ghanaian networks is not 100% —
 * which made a text message a single point of failure on every order. A student
 * pressing this is at least as strong a proof as reading six digits aloud: same
 * person, same phone, and one fewer thing for a stranger to overhear.
 *
 * There is deliberately no rider-side equivalent.
 */
export function useConfirmReceipt() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (orderId: string) => {
      const { data } = await api.post<{ order: Order }>(`/orders/${orderId}/confirm-receipt`);
      return data.order;
    },
    onSuccess: (_order, orderId) => {
      void queryClient.invalidateQueries({ queryKey: ["orders", orderId] });
      void queryClient.invalidateQueries({ queryKey: ["orders"] });
    },
  });
}

/**
 * How many deliveries this student has completed — the number the loyalty
 * discount is keyed on.
 *
 * Derived by counting `delivered` orders rather than fetching a dedicated
 * endpoint, because that is exactly what the server's
 * `StudentDeliveryStats.totalDeliveries` counts. It is used ONLY to make the
 * checkout estimate agree with what will actually be charged; the server
 * recalculates from its own stats row and its number is the one billed.
 *
 * Without this every summary screen quoted the undiscounted price to a loyal
 * student — over-quoting rather than under-quoting, but still a total that
 * changed between the review screen and the receipt.
 */
export function useCompletedDeliveryCount(): number {
  const { data: orders } = useMyOrders();
  return (orders ?? []).filter((o) => o.status === "delivered").length;
}

/** Preview a first-order code before the order exists. The server re-checks on create. */
export async function checkPromoCode(code: string): Promise<{ valid: true; code: string; pct: number } | { valid: false; error: string }> {
  const { data } = await api.get<{ valid: boolean; code?: string; pct?: number; error?: string }>("/orders/promo", { params: { code } });
  return data.valid ? { valid: true, code: data.code!, pct: data.pct! } : { valid: false, error: data.error ?? "That code doesn't work." };
}
