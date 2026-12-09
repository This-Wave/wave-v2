"use client";

import { orderRef } from "@wave/shared";
import { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useAdminAuth } from "../../../providers/AdminAuthProvider";
import { apiFetch } from "../../../lib/api";
import { formatGhs, localPhone, parseNotes, sizeLabel } from "../../../lib/orderFormat";

/**
 * Orders as a printable sheet, one order per page, opened by "Export PDF" on
 * the orders list and on an order. It opens the print dialog once loaded;
 * "Save as PDF" there gives the file. Outside the (app) layout so the sidebar
 * never prints.
 */

interface PrintOrder {
  id: string;
  status: string;
  orderType: string;
  totalAmount: string;
  deliveryFee: string;
  itemPrice: string | null;
  paidAt: string | null;
  paystackRef: string | null;
  scheduledDate: string;
  itemDescription: string;
  senderName?: string | null;
  senderPhone?: string | null;
  pickupNotes?: string | null;
  packageSize?: string | null;
  cancellationReason: string | null;
  createdAt: string;
  originCheckpoint?: { name: string } | null;
  student?: { fullName: string; phone: string; studentId: string | null } | null;
  shop?: { name: string } | null;
  checkpoint?: { name: string } | null;
  rider?: { fullName: string; phone: string | null } | null;
  items: { name: string; quantity: number; unitPrice: string | null }[];
  statusHistory: { status: string; note: string | null; createdAt: string; changer: { fullName: string } | null }[];
}

const STATUS_WORDS: Record<string, string> = {
  payment_pending: "Not paid",
  confirmed: "Paid",
  rider_assigned: "Assigned",
  en_route: "On the way",
  at_checkpoint: "At the checkpoint",
  delivered: "Collected",
  cancelled: "Cancelled",
  refunded: "Refunded",
};

const statusWord = (s: string) => STATUS_WORDS[s] ?? s.replace(/_/g, " ");

const when = (iso: string) =>
  new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

export default function PrintOrdersPage() {
  return (
    <Suspense fallback={<p className="p-10 text-[14px] text-muted">Loading…</p>}>
      <PrintOrders />
    </Suspense>
  );
}

function PrintOrders() {
  const router = useRouter();
  const params = useSearchParams();
  const { accessToken, profile, isLoading } = useAdminAuth();
  const [orders, setOrders] = useState<PrintOrder[] | null>(null);
  const [failed, setFailed] = useState(0);
  const ids = (params.get("ids") ?? "").split(",").filter(Boolean).slice(0, 100);

  useEffect(() => {
    if (!isLoading && (!accessToken || !profile)) router.replace("/login");
  }, [isLoading, accessToken, profile, router]);

  const key = ids.join(",");
  useEffect(() => {
    if (!accessToken || ids.length === 0) return;
    Promise.allSettled(ids.map((id) => apiFetch<{ order: PrintOrder }>(`/admin/orders/${id}`, accessToken))).then((res) => {
      const ok = res.flatMap((r) => (r.status === "fulfilled" ? [r.value.order] : []));
      setFailed(res.length - ok.length);
      setOrders(ok);
    });
    // `ids` is rebuilt every render; `key` is its stable form.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accessToken, key]);

  // Name the file after the orders, then open the print dialog once.
  useEffect(() => {
    if (!orders || orders.length === 0) return;
    const day = new Date().toISOString().slice(0, 10);
    document.title =
      orders.length === 1 ? `Wave order ${orderRef(orders[0]!.id).replace(/^#/, "")}` : `Wave orders ${day} (${orders.length})`;
    const t = setTimeout(() => window.print(), 400);
    return () => clearTimeout(t);
  }, [orders]);

  if (ids.length === 0) return <p className="p-10 text-[14px] text-ink">No orders chosen.</p>;
  if (!orders) return <p className="p-10 text-[14px] text-muted">Loading {ids.length} {ids.length === 1 ? "order" : "orders"}…</p>;

  return (
    <main className="mx-auto max-w-[760px] bg-white px-8 py-8 text-ink print:max-w-none print:p-0">
      <div className="mb-6 flex items-center justify-between gap-4 print:hidden">
        <p className="text-[14px] text-muted">
          {orders.length} {orders.length === 1 ? "order" : "orders"}
          {failed ? ` · ${failed} couldn't load` : ""}
        </p>
        <button
          type="button"
          onClick={() => window.print()}
          className="min-h-10 rounded-control border-b-4 border-lime-edge bg-lime px-4 text-[13px] font-bold uppercase tracking-wider text-[#0b2a21]"
        >
          Save as PDF
        </button>
      </div>
      {orders.map((o, i) => (
        <OrderSheet key={o.id} order={o} last={i === orders.length - 1} />
      ))}
    </main>
  );
}

function OrderSheet({ order: o, last }: { order: PrintOrder; last: boolean }) {
  const notes = parseNotes(o.pickupNotes);
  const pickup = o.orderType === "pickup";
  const from = pickup
    ? [o.senderName, localPhone(o.senderPhone)].filter(Boolean).join(" · ") || "—"
    : (o.shop?.name ?? "—");
  const to = [o.student?.fullName, localPhone(o.student?.phone)].filter(Boolean).join(" · ") || "—";
  const details: [string, string | null | undefined][] = [
    ["Size", sizeLabel(o.packageSize)],
    ["Description", o.itemDescription],
    ["Building", notes.building],
    ["Landmark", notes.landmark],
    ["Handover", notes.handover],
    ["Instructions", notes.instructions],
    ["Student ID", o.student?.studentId],
    ["Rider", o.rider ? [o.rider.fullName, localPhone(o.rider.phone)].filter(Boolean).join(" · ") : null],
    ["Delivery day", new Date(o.scheduledDate).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" })],
  ];
  const money: [string, string | null][] = [
    ["Items", o.itemPrice ? formatGhs(Number(o.itemPrice)) : null],
    ["Delivery fee", formatGhs(Number(o.deliveryFee))],
    ["Total", formatGhs(Number(o.totalAmount))],
  ];

  return (
    <article className={`pb-8 ${last ? "" : "mb-8 border-b border-border print:mb-0 print:border-0 print:[break-after:page]"}`}>
      <header className="flex items-start justify-between gap-4 border-b-2 border-ink pb-3">
        <div>
          <p className="text-[12px] font-bold uppercase tracking-wider text-muted">Ride the Wave · {pickup ? "Pickup" : "Shop order"}</p>
          <h1 className="font-display text-[28px] font-black">{orderRef(o.id).replace(/^#/, "")}</h1>
          <p className="text-[12px] text-muted">Placed {when(o.createdAt)}</p>
        </div>
        <div className="text-right">
          <p className="inline-block rounded-pill border-2 border-ink px-3 py-1 text-[13px] font-bold">{statusWord(o.status)}</p>
          <p className="mt-1 text-[12px] text-muted">{o.paidAt ? `Paid ${when(o.paidAt)}` : "Not paid"}</p>
        </div>
      </header>

      <section className="mt-4 grid grid-cols-2 gap-4 [break-inside:avoid]">
        <Block label={pickup ? "Collect from" : "Buy at"} main={from} sub={o.originCheckpoint?.name} />
        <Block label="Deliver to" main={to} sub={o.checkpoint?.name} />
      </section>

      <Table rows={details} />

      {o.items.length > 0 ? (
        <section className="mt-4 [break-inside:avoid]">
          <h2 className="mb-1 text-[13px] font-bold">Items</h2>
          {o.items.map((it, i) => (
            <div key={`${it.name}-${i}`} className="flex justify-between border-b border-border py-1.5 text-[13px]">
              <span>
                {it.quantity}× {it.name}
              </span>
              <span>{it.unitPrice ? formatGhs(Number(it.unitPrice)) : "—"}</span>
            </div>
          ))}
        </section>
      ) : null}

      <Table rows={money} strongLast />
      {o.paystackRef ? <p className="mt-2 text-[11px] text-muted">Payment ref {o.paystackRef}</p> : null}
      {o.cancellationReason ? <p className="mt-2 text-[13px]">Cancelled: {o.cancellationReason}</p> : null}

      {o.statusHistory.length > 0 ? (
        <section className="mt-4 [break-inside:avoid]">
          <h2 className="mb-1 text-[13px] font-bold">Timeline</h2>
          {[...o.statusHistory].reverse().map((h) => (
            <div key={`${h.createdAt}-${h.status}`} className="flex justify-between gap-4 border-b border-border py-1.5 text-[12.5px]">
              <span>
                {statusWord(h.status)}
                {h.note ? <span className="text-muted"> · {h.note}</span> : null}
              </span>
              <span className="whitespace-nowrap text-muted">{when(h.createdAt)}</span>
            </div>
          ))}
        </section>
      ) : null}
    </article>
  );
}

function Block({ label, main, sub }: { label: string; main: string; sub?: string | null }) {
  return (
    <div className="rounded-card border border-border p-3">
      <p className="text-[11px] font-bold uppercase tracking-wider text-muted">{label}</p>
      <p className="mt-1 text-[15px] font-bold">{main}</p>
      {sub ? <p className="text-[13px] text-muted">{sub}</p> : null}
    </div>
  );
}

function Table({ rows, strongLast }: { rows: [string, string | null | undefined][]; strongLast?: boolean }) {
  const shown = rows.filter(([, v]) => !!v);
  return (
    <section className="mt-4 [break-inside:avoid]">
      {shown.map(([k, v], i) => (
        <div
          key={k}
          className={`flex justify-between gap-6 border-b border-border py-1.5 text-[13px] ${strongLast && i === shown.length - 1 ? "font-bold" : ""}`}
        >
          <span className="text-muted">{k}</span>
          <span className="text-right">{v}</span>
        </div>
      ))}
    </section>
  );
}
