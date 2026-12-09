"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { coversMargin, minimumPrice } from "@wave/shared";
import { useAdminAuth } from "../../../providers/AdminAuthProvider";
import { apiFetch, errorMessage } from "../../../lib/api";
import { FetchErrorBanner } from "../../../components/FetchErrorBanner";
import { PageHeader } from "../../../components/ui/PageHeader";
import { Button } from "../../../components/ui/Button";
import { FormError } from "../../../components/ui/Field";
import { sizeLabel } from "../../../lib/orderFormat";

/**
 * Priority quotes (canvas v8 "Admin Quotes"). A Priority or bulky order arrives
 * with no price. Staff build one from the real costs (Uno's pickup, the trip
 * from HQ, handling) and the target margin. A price under cost + margin is
 * refused unless the owner or an accountant approves it with a reason. The
 * student must accept before they can pay.
 */

interface QuoteOrder {
  id: string;
  ref: string;
  status: string;
  deliveryCategory: "standard" | "priority";
  quoteStatus: string;
  quoteAmount: string | null;
  quoteExpiresAt: string | null;
  scheduledDate: string;
  packageSize: string | null;
  packageWeightKg: string | null;
  itemDescription: string;
  merchant: string | null;
  externalRef: string | null;
  unoPickupCost: string | null;
  allocatedTransportCost: string | null;
  handlingCost: string | null;
  createdAt: string;
  student: { fullName: string } | null;
  originCheckpoint: { name: string } | null;
  checkpoint: { name: string } | null;
}
interface DeliveryCfg {
  unoPickup: Record<string, number>;
  handlingPerOrder: number;
  targetMarginPct: number;
}

const day = (iso: string) =>
  new Date(iso).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });

function Money({ label, value, onChange, readOnly, hint }: { label: string; value: string; onChange: (v: string) => void; readOnly?: boolean; hint?: string }) {
  return (
    <div className="flex items-center justify-between gap-4 border-b border-border/70 py-3 last:border-b-0">
      <div>
        <p className="text-[14px] text-ink">{label}</p>
        {hint ? <p className="text-[12px] text-muted">{hint}</p> : null}
      </div>
      <div className="flex h-10 w-[140px] items-center gap-1 rounded-control border-2 border-line px-3 focus-within:border-ink">
        <span className="text-[13px] text-muted">GH₵</span>
        <input aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} readOnly={readOnly} inputMode="decimal" className="min-w-0 flex-1 bg-transparent text-[14px] font-bold text-ink outline-none" />
      </div>
    </div>
  );
}

export default function QuotesPage() {
  const { accessToken, can } = useAdminAuth();
  const canQuote = can("quotes.manage");
  const canOverride = can("finance.override");
  const [orders, setOrders] = useState<QuoteOrder[] | null>(null);
  const [cfg, setCfg] = useState<DeliveryCfg | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [uno, setUno] = useState("");
  const [transport, setTransport] = useState("");
  const [handling, setHandling] = useState("");
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const [reason, setReason] = useState("");

  const load = useCallback(() => {
    if (!accessToken) return;
    setLoadError(null);
    Promise.all([
      apiFetch<{ orders: QuoteOrder[] }>("/admin/quotes", accessToken),
      apiFetch<DeliveryCfg>("/admin/delivery-config", accessToken),
    ])
      .then(([q, c]) => {
        setOrders(q.orders);
        setCfg(c);
        setOpenId((cur) => (cur && q.orders.some((o) => o.id === cur) ? cur : (q.orders[0]?.id ?? null)));
      })
      .catch(() => setLoadError("Could not load quotes."));
  }, [accessToken]);
  useEffect(load, [load]);

  const open = orders?.find((o) => o.id === openId) ?? null;

  // Prefill from what the order already carries, else the configured rates.
  // Transport has no default: it is never assumed (owner rule 3).
  useEffect(() => {
    if (!open || !cfg) return;
    setUno(open.unoPickupCost ?? (open.packageSize ? String(cfg.unoPickup[open.packageSize] ?? "") : ""));
    setTransport(open.allocatedTransportCost ?? "");
    setHandling(open.handlingCost ?? String(cfg.handlingPerOrder));
    setAmount(open.quoteAmount ?? "");
    setNote("");
    setReason("");
    setError(null);
    setSent(null);
  }, [open, cfg]);

  const cost = (Number(uno) || 0) + (Number(transport) || 0) + (Number(handling) || 0);
  const margin = cfg?.targetMarginPct ?? 20;
  const floor = minimumPrice(cost, margin);
  const price = Number(amount) || 0;
  const below = price > 0 && !coversMargin(price, cost, margin);
  const pct = price > 0 ? ((price - cost) / price) * 100 : null;
  const ready = uno !== "" && transport !== "" && handling !== "" && price > 0 && (!below || (canOverride && reason.trim().length >= 10));

  const waiting = useMemo(() => orders?.filter((o) => o.quoteStatus === "requested") ?? [], [orders]);
  const outstanding = useMemo(() => orders?.filter((o) => o.quoteStatus === "quoted") ?? [], [orders]);

  async function send() {
    if (!open) return;
    setBusy(true);
    setError(null);
    try {
      await apiFetch(`/admin/orders/${open.id}/quote`, accessToken, {
        method: "POST",
        body: JSON.stringify({
          unoPickupCost: Number(uno),
          transportCost: Number(transport),
          handlingCost: Number(handling),
          amount: price,
          ...(note.trim() ? { note: note.trim() } : {}),
          ...(below ? { overrideReason: reason.trim() } : {}),
        }),
      });
      setSent(`Sent GH₵${price.toFixed(2)} to ${open.student?.fullName ?? "the student"}.`);
      load();
    } catch (err) {
      setError(errorMessage(err, "Couldn't send that price."));
    } finally {
      setBusy(false);
    }
  }

  const item = (o: QuoteOrder) => (
    <button
      key={o.id}
      type="button"
      onClick={() => setOpenId(o.id)}
      aria-pressed={openId === o.id}
      className={`block w-full rounded-card border bg-surface px-4 py-3 text-left ${openId === o.id ? "border-ink" : "border-border"}`}
    >
      <div className="flex items-center justify-between">
        <span className="text-[14px] font-bold tracking-wide text-ink">{o.ref}</span>
        <span className="text-[12.5px] text-muted">{day(o.scheduledDate)}</span>
      </div>
      <div className="mt-1 text-[12.5px] text-muted">
        {o.student?.fullName ?? ""} · {o.packageSize ? sizeLabel(o.packageSize) : "Bulky"}
        {o.quoteStatus === "quoted" && o.quoteAmount ? ` · sent GH₵${Number(o.quoteAmount).toFixed(2)}` : ""}
      </div>
    </button>
  );

  return (
    <div className="px-10 py-8">
      <PageHeader title="Priority quotes" subtitle="Price each Priority or bulky order from its real costs. The student accepts before paying." />
      {loadError ? <FetchErrorBanner message={loadError} onRetry={load} /> : null}

      <div className="grid grid-cols-[300px_1fr] gap-6">
        <div className="space-y-5">
          <section className="space-y-2">
            <h2 className="text-[13px] font-bold uppercase tracking-wide text-muted">Needs a price · {waiting.length}</h2>
            {waiting.map(item)}
            {orders && waiting.length === 0 ? <p className="text-[13px] text-muted">Nothing waiting.</p> : null}
          </section>
          <section className="space-y-2">
            <h2 className="text-[13px] font-bold uppercase tracking-wide text-muted">Sent, not accepted · {outstanding.length}</h2>
            {outstanding.map(item)}
          </section>
        </div>

        {open && cfg ? (
          <div className="grid grid-cols-[1fr_320px] gap-6">
            <div className="space-y-5">
              <section className="rounded-card border border-border bg-surface p-5 text-[13.5px]">
                <h2 className="font-display text-[22px] font-black text-ink">{open.ref}</h2>
                <dl className="mt-3 grid grid-cols-[120px_1fr] gap-y-1.5">
                  <dt className="text-muted">Student</dt><dd>{open.student?.fullName}</dd>
                  <dt className="text-muted">Day</dt><dd>{day(open.scheduledDate)} · {open.deliveryCategory === "priority" ? "Priority" : "Standard, bulky"}</dd>
                  <dt className="text-muted">Item</dt><dd>{open.itemDescription}</dd>
                  <dt className="text-muted">Size</dt><dd>{open.packageSize ? sizeLabel(open.packageSize) : "Bulky"}{open.packageWeightKg ? ` · ${open.packageWeightKg} kg` : ""}</dd>
                  <dt className="text-muted">From</dt><dd>{open.originCheckpoint?.name ?? ""}{open.merchant ? ` · ${open.merchant.toUpperCase()} ${open.externalRef ?? ""}` : ""}</dd>
                  <dt className="text-muted">To</dt><dd>{open.checkpoint?.name ?? ""}</dd>
                </dl>
              </section>

              <section>
                <h3 className="mb-2 text-[15px] font-bold text-ink">Costs</h3>
                <div className="rounded-card border border-border bg-surface px-4">
                  <Money label="Uno pickup" value={uno} onChange={setUno} readOnly={!canQuote} hint="Seller to Uno HQ, by size" />
                  <Money label="HQ to campus" value={transport} onChange={setTransport} readOnly={!canQuote} hint="Ask Uno for this trip. Never assumed." />
                  <Money label="Handling" value={handling} onChange={setHandling} readOnly={!canQuote} />
                </div>
              </section>

              <label className="block">
                <span className="mb-1.5 block text-[13.5px] font-bold text-ink">Note to the student <span className="font-normal text-muted">optional</span></span>
                <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} maxLength={280} readOnly={!canQuote} className="w-full resize-none rounded-control border-2 border-line px-4 py-2.5 text-[14px] text-ink outline-none focus:border-ink" />
              </label>
            </div>

            <aside className="space-y-4">
              <div className="rounded-card border border-border bg-surface p-5">
                <div className="flex justify-between text-[13.5px]"><span className="text-muted">Cost</span><span className="font-bold">GH₵{cost.toFixed(2)}</span></div>
                <div className="mt-1 flex justify-between text-[13.5px]"><span className="text-muted">Lowest price at {margin}%</span><span className="font-bold">GH₵{floor.toFixed(2)}</span></div>
                <label className="mt-4 block">
                  <span className="mb-1.5 block text-[13.5px] font-bold text-ink">Price to the student</span>
                  <div className="flex h-12 items-center gap-1 rounded-control border-2 border-line px-3 focus-within:border-ink">
                    <span className="text-[14px] text-muted">GH₵</span>
                    <input aria-label="Price to the student" value={amount} onChange={(e) => setAmount(e.target.value)} readOnly={!canQuote} inputMode="decimal" className="min-w-0 flex-1 bg-transparent text-[20px] font-black text-ink outline-none" />
                  </div>
                </label>
                {pct != null ? (
                  <p className={`mt-2 text-[13px] font-bold ${below ? "text-danger-text" : "text-[#02833f]"}`}>
                    Margin {pct.toFixed(1)}%{below ? `, under the ${margin}% target` : ""}
                  </p>
                ) : null}
                {below ? (
                  canOverride ? (
                    <label className="mt-3 block">
                      <span className="mb-1.5 block text-[13px] font-bold text-ink">Why approve it below the target?</span>
                      <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2} className="w-full resize-none rounded-control border-2 border-line px-3 py-2 text-[13.5px] outline-none focus:border-ink" />
                      <span className="text-[12px] text-muted">Recorded in the activity log.</span>
                    </label>
                  ) : (
                    <p className="mt-3 text-[12.5px] text-muted">Only the owner or an accountant can send a price under the target.</p>
                  )
                ) : null}
              </div>
              <FormError message={error} />
              {sent ? <p role="status" className="text-[13px] font-bold text-[#02833f]">{sent}</p> : null}
              {canQuote ? (
                <Button label={busy ? "Sending" : open.quoteStatus === "quoted" ? "Send a new price" : "Send price"} onClick={send} disabled={busy || !ready} />
              ) : (
                <p className="text-[12.5px] text-muted">Your role can see quotes but not send them.</p>
              )}
              <p className="text-[12px] text-muted">The student has 24 hours to accept.</p>
            </aside>
          </div>
        ) : orders && orders.length === 0 ? (
          <p className="text-[13px] text-muted">No Priority orders waiting.</p>
        ) : null}
      </div>
    </div>
  );
}
