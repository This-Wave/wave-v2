"use client";

import { orderRef } from "@wave/shared";
import { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useAdminAuth } from "../../../providers/AdminAuthProvider";
import { apiFetch } from "../../../lib/api";
import { localPhone, parseNotes, sizeLabel } from "../../../lib/orderFormat";

/**
 * Paid orders as a printable sheet in the delivery partner's format, opened by "Export PDF" on
 * the orders list and on an order. It opens the print dialog once loaded;
 * "Save as PDF" there gives the file. Outside the (app) layout so the sidebar
 * never prints. No prices or payment references (owner, 2026-12-09): the
 * sheet goes to riders and partners, so it carries what to move, not money.
 * The only phone number is the sender's (owner, 2026-12-09).
 */

interface PrintOrder {
  id: string;
  status: string;
  orderType: string;
  paidAt: string | null;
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
  items: { name: string; quantity: number }[];
  statusHistory: { status: string; note: string | null; createdAt: string; changer: { fullName: string } | null }[];
}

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
  const [skipped, setSkipped] = useState(0);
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
      setSkipped(ok.filter((o) => !isPaid(o)).length);
      setOrders(ok.filter(isPaid));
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
  if (orders.length === 0) return <p className="p-10 text-[14px] text-ink">None of these orders is paid, so there is nothing to export.</p>;

  return (
    <main className="mx-auto max-w-[760px] bg-white px-8 py-8 text-ink print:max-w-none print:p-0">
      <div className="mb-6 flex items-center justify-between gap-4 print:hidden">
        <p className="text-[14px] text-muted">
          {orders.length} {orders.length === 1 ? "order" : "orders"}
          {skipped ? ` · ${skipped} left out (not paid or cancelled)` : ""}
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

/** Paid and still going ahead: the only orders a partner should collect. */
function isPaid(o: PrintOrder): boolean {
  return !!o.paidAt && !["cancelled", "refunded", "payment_pending"].includes(o.status);
}

/**
 * The delivery partner's own job format (owner, 2026-12-09): pickup location,
 * contact and items, then where it goes. Drop-off is always Wave at Ashesi.
 */
const DROP_OFF = {
  name: "Ride the Wave Logistics",
  location: "Ashesi University",
  contact: "0550076503",
};

function OrderSheet({ order: o, last }: { order: PrintOrder; last: boolean }) {
  const notes = parseNotes(o.pickupNotes);
  const pickup = o.orderType === "pickup";
  const location = pickup
    ? [notes.building, notes.landmark ? `landmark: ${notes.landmark}` : null, o.originCheckpoint?.name].filter(Boolean).join(", ")
    : (o.shop?.name ?? "");
  const contact = pickup ? [o.senderName, localPhone(o.senderPhone)].filter(Boolean).join(", ") : (o.shop?.name ?? "");
  const goods = o.items.length > 0 ? o.items.map((it) => `${it.quantity}× ${it.name}`).join(", ") : o.itemDescription;
  const size = sizeLabel(o.packageSize);
  const items = [goods, size ? `(${size})` : null].filter(Boolean).join(" ");
  const extra = [notes.handover ? `Handover: ${notes.handover}` : null, notes.instructions].filter(Boolean).join(". ");

  return (
    <article className={`pb-6 [break-inside:avoid] ${last ? "" : "mb-6 border-b border-border"}`}>
      <p className="mb-2 text-[12px] font-bold text-muted">
        {orderRef(o.id).replace(/^#/, "")} · {new Date(o.scheduledDate).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" })}
      </p>
      <Line k="Pickup location" v={location || "—"} />
      <Line k="Pickup contact" v={contact || "—"} />
      <Line k="Pickup Item(s)" v={items || "—"} />
      {extra ? <Line k="Note" v={extra} /> : null}
      <div className="h-3" />
      <Line k="Drop-off name" v={DROP_OFF.name} />
      <Line k="Drop-off location" v={DROP_OFF.location} />
      <Line k="Drop-off contact" v={DROP_OFF.contact} />
    </article>
  );
}

function Line({ k, v }: { k: string; v: string }) {
  return (
    <p className="py-0.5 text-[14px] leading-snug">
      <span className="font-bold">{k}:</span> {v}
    </p>
  );
}
