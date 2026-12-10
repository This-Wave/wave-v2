"use client";

import { useCallback, useEffect, useState } from "react";
import { DEFAULT_SCHEDULE, upcomingStandardRuns } from "@wave/shared";
import { useAdminAuth } from "../../../providers/AdminAuthProvider";
import { apiFetch, errorMessage } from "../../../lib/api";
import { FetchErrorBanner } from "../../../components/FetchErrorBanner";
import { PageHeader } from "../../../components/ui/PageHeader";
import { Button, RowAction } from "../../../components/ui/Button";
import { FormError } from "../../../components/ui/Field";
import { sizeLabel } from "../../../lib/orderFormat";

/**
 * Shipments (canvas v8 "Admin Shipments"). One Standard run (Monday, Wednesday, Saturday)
 * is one load from Uno HQ to campus. Uno invoices the whole load by weight, so
 * the invoice is recorded here once and split across the orders: never typed
 * per parcel and never guessed. Until it is recorded, profit shows as unknown.
 */

interface Economics {
  revenue: number;
  unoPickup: number;
  transport: number;
  handling: number;
  cost: number;
  profit: number;
  marginPct: number | null;
}
interface ShipmentRow {
  id: string;
  runDate: string;
  category: "standard" | "priority";
  status: string;
  invoiceAmount: string | null;
  invoiceRef: string | null;
  totalWeightKg: string | null;
  allocationMethod: string;
  orderCount: number;
  economics: Economics;
  university: { name: string };
}
interface ShipmentOrder {
  id: string;
  ref: string;
  status: string;
  deliveryCategory: string;
  packageSize: string | null;
  packageWeightKg: string | null;
  allocatedTransportCost: string | null;
  itemDescription: string;
  merchant: string | null;
  externalRef: string | null;
  pickedUpAt: string | null;
  hqArrivedAt: string | null;
  campusArrivedAt: string | null;
  deliveredAt: string | null;
  student: { fullName: string } | null;
  economics: Economics;
}
interface ShipmentDetail extends Omit<ShipmentRow, "orderCount"> {
  orders: ShipmentOrder[];
}

const ghs = (n: number) => `${n < 0 ? "−" : ""}GH₵${Math.abs(n).toFixed(2)}`;
const day = (iso: string) =>
  new Date(iso).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });

const STAGES = [
  { key: "picked_up", label: "Mark collected", field: "pickedUpAt" },
  { key: "at_hq", label: "Mark at Uno HQ", field: "hqArrivedAt" },
  { key: "on_campus", label: "Mark on campus", field: "campusArrivedAt" },
] as const;

export default function ShipmentsPage() {
  const { accessToken, can } = useAdminAuth();
  const canManage = can("shipments.manage");
  const [list, setList] = useState<ShipmentRow[] | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [detail, setDetail] = useState<ShipmentDetail | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [invoice, setInvoice] = useState("");
  const [invoiceRef, setInvoiceRef] = useState("");
  const [weights, setWeights] = useState<Record<string, string>>({});
  const [standardDays, setStandardDays] = useState<number[] | null>(null);

  const load = useCallback(() => {
    if (!accessToken) return;
    setLoadError(null);
    apiFetch<{ shipments: ShipmentRow[] }>("/admin/shipments", accessToken)
      .then((r) => {
        setList(r.shipments);
        setOpenId((cur) => cur ?? r.shipments[0]?.id ?? null);
      })
      .catch(() => setLoadError("Could not load shipments."));
    apiFetch<{ schedule: { standardDays: number[] } }>("/admin/delivery-config", accessToken)
      .then((c) => setStandardDays(c.schedule.standardDays))
      .catch(() => undefined);
  }, [accessToken]);

  const loadDetail = useCallback(() => {
    if (!accessToken || !openId) return;
    apiFetch<{ shipment: ShipmentDetail }>(`/admin/shipments/${openId}`, accessToken)
      .then((r) => {
        setDetail(r.shipment);
        setInvoice(r.shipment.invoiceAmount ?? "");
        setInvoiceRef(r.shipment.invoiceRef ?? "");
        setWeights(Object.fromEntries(r.shipment.orders.map((o) => [o.id, o.packageWeightKg ?? ""])));
      })
      .catch(() => setLoadError("Could not load that shipment."));
  }, [accessToken, openId]);

  useEffect(load, [load]);
  useEffect(loadDetail, [loadDetail]);

  async function act(fn: () => Promise<unknown>, fallback: string) {
    setBusy(true);
    setActionError(null);
    try {
      await fn();
      load();
      loadDetail();
    } catch (err) {
      setActionError(errorMessage(err, fallback));
    } finally {
      setBusy(false);
    }
  }

  const schedule = { ...DEFAULT_SCHEDULE, ...(standardDays ? { standardDays } : {}) };
  const nextRuns = upcomingStandardRuns(new Date(), 3, schedule)
    .map((d) => d.toISOString().slice(0, 10))
    .filter(
    (d) => !list?.some((s) => s.category === "standard" && s.runDate.slice(0, 10) === d),
  );

  const createRun = (runDate: string) =>
    act(
      async () => {
        const r = await apiFetch<{ shipment: { id: string } }>("/admin/shipments", accessToken, {
          method: "POST",
          body: JSON.stringify({ runDate, category: "standard" }),
        });
        await apiFetch(`/admin/shipments/${r.shipment.id}/fill`, accessToken, { method: "POST" });
        setOpenId(r.shipment.id);
      },
      "Couldn't create that run.",
    );

  const saveInvoice = () =>
    act(
      () =>
        apiFetch(`/admin/shipments/${openId}`, accessToken, {
          method: "PATCH",
          body: JSON.stringify({
            invoiceAmount: invoice.trim() === "" ? null : Number(invoice),
            invoiceRef: invoiceRef.trim() || null,
            totalWeightKg:
              detail?.orders.reduce((t, o) => t + (Number(weights[o.id]) || 0), 0) || null,
          }),
        }),
      "Couldn't save the invoice.",
    );

  const saveWeight = (orderId: string) =>
    act(
      () =>
        apiFetch(`/admin/orders/${orderId}/logistics`, accessToken, {
          method: "PATCH",
          body: JSON.stringify({ packageWeightKg: weights[orderId] === "" ? null : Number(weights[orderId]) }),
        }),
      "Couldn't save that weight.",
    );

  const stage = (orderId: string, s: string) =>
    act(
      () => apiFetch(`/admin/orders/${orderId}/logistics`, accessToken, { method: "PATCH", body: JSON.stringify({ stage: s }) }),
      "Couldn't update that parcel.",
    );

  const setStatus = (status: string) =>
    act(
      () => apiFetch(`/admin/shipments/${openId}`, accessToken, { method: "PATCH", body: JSON.stringify({ status }) }),
      "Couldn't update the shipment.",
    );

  const e = detail?.economics;
  const invoiced = detail?.invoiceAmount != null;

  return (
    <div className="px-10 py-8">
      <PageHeader
        title="Shipments"
        subtitle="One load from Uno HQ to campus per Standard run. Record Uno's invoice once; it is split across the orders."
        action={
          canManage && nextRuns.length > 0 ? (
            <div className="flex gap-2">
              {nextRuns.slice(0, 2).map((d) => (
                <Button key={d} label={`New run ${day(d)}`} variant="secondary" disabled={busy} onClick={() => createRun(d)} />
              ))}
            </div>
          ) : null
        }
      />
      {loadError ? <FetchErrorBanner message={loadError} onRetry={load} /> : null}
      <FormError message={actionError} />

      <div className="grid grid-cols-[260px_minmax(0,1fr)] gap-6">
        <div className="space-y-2">
          {list?.length === 0 ? <p className="text-[13px] text-muted">No shipments yet. Start the next run.</p> : null}
          {list?.map((s) => (
            <button
              key={s.id}
              type="button"
              onClick={() => setOpenId(s.id)}
              aria-pressed={openId === s.id}
              className={`block w-full rounded-card border px-4 py-3 text-left ${openId === s.id ? "border-ink bg-surface" : "border-border bg-surface"}`}
            >
              <div className="flex items-center justify-between">
                <span className="text-[14px] font-bold text-ink">{day(s.runDate)}</span>
                <span className="text-[12px] font-bold uppercase tracking-wide text-muted">{s.category}</span>
              </div>
              <div className="mt-1 flex justify-between text-[12.5px] text-muted">
                <span>
                  {s.orderCount} orders · {s.status.replace("_", " ")}
                </span>
                <span className={s.invoiceAmount == null ? "" : s.economics.profit < 0 ? "font-bold text-danger-text" : "font-bold text-[#02833f]"}>
                  {s.invoiceAmount == null ? "No invoice" : ghs(s.economics.profit)}
                </span>
              </div>
            </button>
          ))}
        </div>

        {detail && e ? (
          <div className="min-w-0 space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="font-display text-[22px] font-black text-ink">
                {day(detail.runDate)} · {detail.university.name}
              </h2>
              {canManage ? (
                <div className="flex flex-wrap gap-2">
                  {detail.status === "planned" ? <Button label="Left Uno HQ" variant="secondary" disabled={busy} onClick={() => setStatus("in_transit")} /> : null}
                  {detail.status === "in_transit" ? <Button label="Arrived on campus" variant="secondary" disabled={busy} onClick={() => setStatus("arrived")} /> : null}
                  {detail.status === "arrived" ? <Button label="Close shipment" variant="secondary" disabled={busy || !invoiced} onClick={() => setStatus("closed")} /> : null}
                  <Button
                    label="Add paid orders"
                    variant="secondary"
                    disabled={busy}
                    onClick={() => act(() => apiFetch(`/admin/shipments/${openId}/fill`, accessToken, { method: "POST" }), "Couldn't add orders.")}
                  />
                </div>
              ) : null}
            </div>

            <div className="grid grid-cols-4 gap-3">
              {[
                { label: "Revenue", value: ghs(e.revenue) },
                { label: "Costs", value: invoiced ? ghs(e.cost) : "—" },
                { label: "Profit", value: invoiced ? ghs(e.profit) : "—", accent: true },
                { label: "Margin", value: invoiced && e.marginPct != null ? `${e.marginPct.toFixed(1)}%` : "—" },
              ].map((t) => (
                <div key={t.label} className={`min-w-0 rounded-card border p-4 ${t.accent ? "border-ink bg-ink" : "border-border bg-surface"}`}>
                  <div className={`text-[12.5px] ${t.accent ? "text-[#fdfcf8]" : "text-muted"}`}>{t.label}</div>
                  <div className={`mt-1 truncate font-display text-[24px] font-black leading-tight ${t.accent ? "text-[#fdfcf8]" : "text-ink"}`}>{t.value}</div>
                </div>
              ))}
            </div>
            {invoiced ? (
              <p className="text-[12.5px] text-muted">
                Uno pickups {ghs(e.unoPickup)} · HQ to campus {ghs(e.transport)} · handling {ghs(e.handling)}
              </p>
            ) : (
              <p className="text-[12.5px] text-muted">Profit is shown once Uno&apos;s invoice is recorded. Nothing is assumed.</p>
            )}

            <section className="rounded-card border border-border bg-surface p-5">
              <h3 className="mb-3 text-[15px] font-bold text-ink">Uno invoice, HQ to campus</h3>
              <div className="flex flex-wrap items-end gap-3">
                <label className="block">
                  <span className="mb-1 block text-[12.5px] font-bold text-ink">Amount</span>
                  <div className="flex h-10 w-[150px] items-center gap-1 rounded-control border-2 border-line px-3 focus-within:border-ink">
                    <span className="text-[13px] text-muted">GH₵</span>
                    <input value={invoice} onChange={(ev) => setInvoice(ev.target.value)} readOnly={!canManage} inputMode="decimal" className="min-w-0 flex-1 bg-transparent text-[14px] font-bold text-ink outline-none" />
                  </div>
                </label>
                <label className="block">
                  <span className="mb-1 block text-[12.5px] font-bold text-ink">Invoice no.</span>
                  <input value={invoiceRef} onChange={(ev) => setInvoiceRef(ev.target.value)} readOnly={!canManage} className="h-10 w-[180px] rounded-control border-2 border-line px-3 text-[14px] text-ink outline-none focus:border-ink" />
                </label>
                <label className="block">
                  <span className="mb-1 block text-[12.5px] font-bold text-ink">Split by</span>
                  <select
                    value={detail.allocationMethod}
                    disabled={!canManage || busy}
                    onChange={(ev) =>
                      act(
                        () => apiFetch(`/admin/shipments/${openId}`, accessToken, { method: "PATCH", body: JSON.stringify({ allocationMethod: ev.target.value }) }),
                        "Couldn't change the split.",
                      )
                    }
                    className="h-10 rounded-control border-2 border-line bg-surface px-3 text-[14px] text-ink"
                  >
                    <option value="weight">Weight</option>
                    <option value="size">Size</option>
                    <option value="equal">Equally</option>
                  </select>
                </label>
                {canManage ? <Button label={busy ? "Saving" : "Save and split"} onClick={saveInvoice} disabled={busy} /> : null}
              </div>
              <p className="mt-2 text-[12px] text-muted">A parcel not yet weighed counts at its size&apos;s maximum weight.</p>
            </section>

            <div className="overflow-x-auto rounded-card border border-border bg-surface">
              <table className="w-full text-[13px]">
                <thead>
                  <tr className="border-b border-border text-left text-muted">
                    <th className="px-4 py-2.5 font-normal">Order</th>
                    <th className="px-3 py-2.5 font-normal">Student</th>
                    <th className="px-3 py-2.5 font-normal">Size</th>
                    <th className="px-3 py-2.5 font-normal">Weight</th>
                    <th className="px-3 py-2.5 font-normal">Stage</th>
                    <th className="px-3 py-2.5 text-right font-normal">Price</th>
                    <th className="px-3 py-2.5 text-right font-normal">Uno + share</th>
                    <th className="px-4 py-2.5 text-right font-normal">Profit</th>
                  </tr>
                </thead>
                <tbody>
                  {detail.orders.map((o) => {
                    const next = STAGES.find((s) => !o[s.field]);
                    return (
                      <tr key={o.id} className="border-b border-border last:border-0">
                        <td className="px-4 py-2.5">
                          <div className="font-bold tracking-wide">{o.ref}</div>
                          {o.merchant ? <div className="text-[11.5px] uppercase text-muted">{o.merchant} {o.externalRef}</div> : null}
                          {o.deliveryCategory === "priority" ? <div className="text-[11.5px] font-bold text-muted">PRIORITY</div> : null}
                        </td>
                        <td className="px-3 py-2.5">{o.student?.fullName ?? ""}</td>
                        <td className="px-3 py-2.5">{o.packageSize ? sizeLabel(o.packageSize) : ""}</td>
                        <td className="px-3 py-2.5">
                          <div className="flex items-center gap-1">
                            <input
                              aria-label={`Weight of ${o.ref}`}
                              value={weights[o.id] ?? ""}
                              onChange={(ev) => setWeights((w) => ({ ...w, [o.id]: ev.target.value }))}
                              onBlur={() => (weights[o.id] ?? "") !== (o.packageWeightKg ?? "") && canManage && saveWeight(o.id)}
                              readOnly={!canManage}
                              inputMode="decimal"
                              className="h-8 w-16 rounded-control border-2 border-line px-2 text-[13px] outline-none focus:border-ink"
                            />
                            <span className="text-muted">kg</span>
                          </div>
                        </td>
                        <td className="px-3 py-2.5">
                          {o.deliveredAt ? "Delivered" : next ? (
                            canManage ? <RowAction label={next.label} onClick={() => stage(o.id, next.key)} disabled={busy} /> : <span className="text-muted">Waiting</span>
                          ) : "On campus"}
                        </td>
                        <td className="px-3 py-2.5 text-right">{ghs(o.economics.revenue)}</td>
                        <td className="px-3 py-2.5 text-right text-muted">
                          {ghs(o.economics.unoPickup)} + {o.allocatedTransportCost == null ? "?" : ghs(o.economics.transport)}
                        </td>
                        <td className={`px-4 py-2.5 text-right font-bold ${!invoiced ? "text-muted" : o.economics.profit < 0 ? "text-danger-text" : "text-[#02833f]"}`}>
                          {invoiced ? ghs(o.economics.profit) : "—"}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {detail.orders.length === 0 ? <p className="px-4 py-4 text-[13px] text-muted">No orders on this run yet.</p> : null}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
