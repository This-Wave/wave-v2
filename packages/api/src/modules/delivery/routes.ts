import type { FastifyInstance, FastifyRequest } from "fastify";
import { Prisma } from "@prisma/client";
import {
  QUOTE_TTL_HOURS,
  allocateInvoice,
  assignShipmentSchema,
  coversMargin,
  createShipmentSchema,
  financialApproveSchema,
  hasPermission,
  logisticsUpdateSchema,
  minimumPrice,
  orderEconomics,
  orderRef,
  sendQuoteSchema,
  sumEconomics,
  updateShipmentSchema,
  type AllocationMethod,
  type OrderEconomics,
} from "@wave/shared";
import { loadDeliveryConfig } from "./config";
import { pushToProfiles } from "../notifications/dispatch";

/**
 * Standard and Priority delivery (owner, 2026-12-09).
 *
 * Student: accept or decline a Priority quote.
 * Admin: shipments (one per Standard run), Uno's invoice and its allocation,
 * Priority quotes, parcel stages, financial approval and profit reports.
 *
 * Money rules from the owner's spec, enforced here:
 *  1. a quoted order is never charged the Standard price (it is 0 until accepted);
 *  2. the HQ → Ashesi invoice is one charge per shipment, split across its orders;
 *  3. no invoice is assumed: allocation only runs on a recorded amount;
 *  4. a price below cost + target margin needs `finance.override` and a reason.
 */

const n = (v: Prisma.Decimal | number | string | null | undefined) => (v == null ? null : Number(v));

const ECON_SELECT = {
  id: true,
  status: true,
  paidAt: true,
  totalAmount: true,
  deliveryCategory: true,
  packageSize: true,
  packageWeightKg: true,
  unoPickupCost: true,
  allocatedTransportCost: true,
  handlingCost: true,
  shipmentId: true,
} as const;

type EconRow = Prisma.OrderGetPayload<{ select: typeof ECON_SELECT }>;

/** Revenue counts only money actually taken; a cancelled or refunded order earns nothing. */
function econOf(o: EconRow): OrderEconomics {
  const earned = !!o.paidAt && o.status !== "cancelled" && o.status !== "refunded";
  return orderEconomics({
    revenue: earned ? Number(o.totalAmount) : 0,
    unoPickup: earned ? n(o.unoPickupCost) : 0,
    transport: earned ? n(o.allocatedTransportCost) : 0,
    handling: earned ? n(o.handlingCost) : 0,
  });
}

function campusWhere(request: FastifyRequest) {
  const campus = request.user?.campusId;
  return campus ? { universityId: campus } : {};
}

async function allocate(fastify: FastifyInstance, shipmentId: string) {
  const shipment = await fastify.prisma.shipment.findUnique({
    where: { id: shipmentId },
    select: { invoiceAmount: true, allocationMethod: true, orders: { select: ECON_SELECT } },
  });
  if (!shipment || shipment.invoiceAmount == null) return null;
  const cfg = await loadDeliveryConfig(fastify.prisma);
  const live = shipment.orders.filter((o) => o.status !== "cancelled" && o.status !== "refunded");
  const shares = allocateInvoice(
    Number(shipment.invoiceAmount),
    live.map((o) => ({ id: o.id, weightKg: n(o.packageWeightKg), size: o.packageSize })),
    shipment.allocationMethod as AllocationMethod,
    cfg.maxKg,
  );
  await fastify.prisma.$transaction([
    ...Object.entries(shares).map(([id, amount]) =>
      fastify.prisma.order.update({ where: { id }, data: { allocatedTransportCost: amount } }),
    ),
    // Cancelled orders carry no share of the load.
    fastify.prisma.order.updateMany({
      where: { shipmentId, status: { in: ["cancelled", "refunded"] } },
      data: { allocatedTransportCost: 0 },
    }),
    fastify.prisma.shipment.update({ where: { id: shipmentId }, data: { allocatedAt: new Date() } }),
  ]);
  return shares;
}

export async function deliveryStudentRoutes(fastify: FastifyInstance) {
  const own = async (request: FastifyRequest) => {
    const { id } = request.params as { id: string };
    const order = await fastify.prisma.order.findUnique({ where: { id } });
    return order && order.studentId === request.user!.id ? order : null;
  };

  /** Accept a Priority quote: the quoted amount becomes the price, then the student pays. */
  fastify.post("/:id/quote/accept", { preHandler: [fastify.authenticate, fastify.requireRole("student")] }, async (request, reply) => {
    const order = await own(request);
    if (!order) return reply.code(404).send({ error: "Order not found" });
    if (order.quoteStatus !== "quoted" || order.quoteAmount == null) {
      return reply.code(409).send({ error: "There's no price waiting on this order." });
    }
    if (order.quoteExpiresAt && order.quoteExpiresAt.getTime() < Date.now()) {
      await fastify.prisma.order.update({ where: { id: order.id }, data: { quoteStatus: "expired" } });
      return reply.code(409).send({ error: "This price has expired. Ask for a new one.", code: "quote_expired" });
    }
    const amount = Number(order.quoteAmount);
    const updated = await fastify.prisma.order.update({
      where: { id: order.id },
      data: { quoteStatus: "accepted", quoteAcceptedAt: new Date(), deliveryFee: amount, totalAmount: amount, discountApplied: 0, promoCode: null },
      select: { id: true, quoteStatus: true, totalAmount: true },
    });
    return reply.send({ order: updated });
  });

  /** Decline: nothing was charged, so the order simply closes. */
  fastify.post("/:id/quote/decline", { preHandler: [fastify.authenticate, fastify.requireRole("student")] }, async (request, reply) => {
    const order = await own(request);
    if (!order) return reply.code(404).send({ error: "Order not found" });
    if (order.paidAt || !order.quoteStatus || order.quoteStatus === "accepted") {
      return reply.code(409).send({ error: "This order can't be declined now." });
    }
    await fastify.prisma.order.update({
      where: { id: order.id },
      data: { quoteStatus: "declined", status: "cancelled", cancellationReason: "Price declined" },
    });
    await fastify.prisma.orderStatusHistory.create({
      data: { orderId: order.id, status: "cancelled", changedBy: request.user!.id, note: "Priority price declined" },
    });
    return reply.send({ ok: true });
  });
}

export async function deliveryAdminRoutes(fastify: FastifyInstance) {
  fastify.addHook("preHandler", fastify.authenticate);

  fastify.get("/delivery-config", { preHandler: fastify.requirePermission("ops.read") }, async (_request, reply) => {
    return reply.send(await loadDeliveryConfig(fastify.prisma));
  });

  // --- shipments ------------------------------------------------------------

  fastify.get("/shipments", { preHandler: fastify.requirePermission("ops.read") }, async (request, reply) => {
    const q = request.query as { category?: string; from?: string; to?: string };
    const shipments = await fastify.prisma.shipment.findMany({
      where: {
        ...campusWhere(request),
        ...(q.category === "standard" || q.category === "priority" ? { category: q.category } : {}),
        ...(q.from || q.to ? { runDate: { ...(q.from ? { gte: new Date(q.from) } : {}), ...(q.to ? { lte: new Date(q.to) } : {}) } } : {}),
      },
      orderBy: { runDate: "desc" },
      take: 60,
      include: { university: { select: { name: true } }, orders: { select: ECON_SELECT } },
    });
    return reply.send({
      shipments: shipments.map(({ orders, ...s }) => ({
        ...s,
        orderCount: orders.filter((o) => o.status !== "cancelled" && o.status !== "refunded").length,
        economics: sumEconomics(orders.map(econOf)),
      })),
    });
  });

  fastify.post("/shipments", { preHandler: fastify.requirePermission("shipments.manage") }, async (request, reply) => {
    const parsed = createShipmentSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "Invalid payload", details: parsed.error.flatten() });
    const universityId = request.user?.campusId ?? parsed.data.universityId;
    if (!universityId) return reply.code(400).send({ error: "Pick a campus" });
    const runDate = new Date(parsed.data.runDate);
    if (parsed.data.category === "standard") {
      const cfg = await loadDeliveryConfig(fastify.prisma);
      if (!cfg.schedule.standardDays.includes(runDate.getUTCDay())) {
        return reply.code(400).send({ error: "Standard shipments run on the Standard days only" });
      }
    }
    const shipment = await fastify.prisma.shipment.create({
      data: { universityId, runDate, category: parsed.data.category, notes: parsed.data.notes, createdById: request.user!.id },
    });
    await request.audit({ action: "shipment.created", category: "order", entityType: "shipment", entityId: shipment.id, metadata: { runDate: parsed.data.runDate, category: parsed.data.category } });
    return reply.code(201).send({ shipment });
  });

  fastify.get("/shipments/:id", { preHandler: fastify.requirePermission("ops.read") }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const shipment = await fastify.prisma.shipment.findFirst({
      where: { id, ...campusWhere(request) },
      include: {
        university: { select: { name: true } },
        orders: {
          select: {
            ...ECON_SELECT,
            itemDescription: true,
            merchant: true,
            externalRef: true,
            scheduledDate: true,
            pickedUpAt: true,
            hqArrivedAt: true,
            campusArrivedAt: true,
            deliveredAt: true,
            student: { select: { fullName: true } },
          },
          orderBy: { createdAt: "asc" },
        },
      },
    });
    if (!shipment) return reply.code(404).send({ error: "Shipment not found" });
    const rows = shipment.orders.map((o) => ({ ...o, ref: orderRef(o.id), economics: econOf(o) }));
    return reply.send({ shipment: { ...shipment, orders: rows, economics: sumEconomics(rows.map((r) => r.economics)) } });
  });

  fastify.patch("/shipments/:id", { preHandler: fastify.requirePermission("shipments.manage") }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const parsed = updateShipmentSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "Invalid payload", details: parsed.error.flatten() });
    const existing = await fastify.prisma.shipment.findFirst({ where: { id, ...campusWhere(request) } });
    if (!existing) return reply.code(404).send({ error: "Shipment not found" });
    const d = parsed.data;
    const shipment = await fastify.prisma.shipment.update({
      where: { id },
      data: {
        ...(d.invoiceAmount !== undefined ? { invoiceAmount: d.invoiceAmount } : {}),
        ...(d.invoiceRef !== undefined ? { invoiceRef: d.invoiceRef } : {}),
        ...(d.totalWeightKg !== undefined ? { totalWeightKg: d.totalWeightKg } : {}),
        ...(d.allocationMethod ? { allocationMethod: d.allocationMethod } : {}),
        ...(d.status ? { status: d.status } : {}),
        ...(d.notes !== undefined ? { notes: d.notes } : {}),
      },
    });
    // Re-split whenever the invoice or the method changes; nothing is split
    // until a real invoice amount is recorded.
    let shares = null;
    if (shipment.invoiceAmount != null && (d.invoiceAmount !== undefined || d.allocationMethod)) {
      shares = await allocate(fastify, id);
    }
    if (shipment.invoiceAmount == null && d.invoiceAmount === null) {
      await fastify.prisma.order.updateMany({ where: { shipmentId: id }, data: { allocatedTransportCost: null } });
    }
    await request.audit({ action: "shipment.updated", category: "order", entityType: "shipment", entityId: id, metadata: { ...d, allocated: !!shares } });
    return reply.send({ shipment, allocated: shares });
  });

  /** Put every paid Standard order for this run on the shipment. Priority orders never join automatically. */
  fastify.post("/shipments/:id/fill", { preHandler: fastify.requirePermission("shipments.manage") }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const shipment = await fastify.prisma.shipment.findFirst({ where: { id, ...campusWhere(request) } });
    if (!shipment) return reply.code(404).send({ error: "Shipment not found" });
    const result = await fastify.prisma.order.updateMany({
      where: {
        universityId: shipment.universityId,
        scheduledDate: shipment.runDate,
        deliveryCategory: shipment.category,
        shipmentId: null,
        paidAt: { not: null },
        isTest: false,
        status: { notIn: ["cancelled", "refunded", "delivered"] },
      },
      data: { shipmentId: id },
    });
    if (shipment.invoiceAmount != null) await allocate(fastify, id);
    await request.audit({ action: "shipment.filled", category: "order", entityType: "shipment", entityId: id, metadata: { added: result.count } });
    return reply.send({ added: result.count });
  });

  fastify.patch("/orders/:id/shipment", { preHandler: fastify.requirePermission("shipments.manage") }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const parsed = assignShipmentSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "Invalid payload" });
    const order = await fastify.prisma.order.findFirst({ where: { id, ...campusWhere(request) }, select: { id: true, deliveryCategory: true, shipmentId: true, universityId: true } });
    if (!order) return reply.code(404).send({ error: "Order not found" });
    if (parsed.data.shipmentId) {
      const shipment = await fastify.prisma.shipment.findFirst({ where: { id: parsed.data.shipmentId, universityId: order.universityId } });
      if (!shipment) return reply.code(404).send({ error: "Shipment not found on this campus" });
      if (order.deliveryCategory === "priority" && shipment.category === "standard" && !parsed.data.allowPriority) {
        return reply.code(409).send({ error: "This is a Priority order. Confirm to put it on a Standard run.", code: "priority_needs_approval" });
      }
    }
    await fastify.prisma.order.update({ where: { id }, data: { shipmentId: parsed.data.shipmentId, ...(parsed.data.shipmentId ? {} : { allocatedTransportCost: null }) } });
    for (const sid of [order.shipmentId, parsed.data.shipmentId]) if (sid) await allocate(fastify, sid);
    await request.audit({ action: "order.shipment_assigned", category: "order", entityType: "order", entityId: id, metadata: { shipmentId: parsed.data.shipmentId, allowPriority: parsed.data.allowPriority } });
    return reply.send({ ok: true });
  });

  /** Parcel stages (collected, at Uno HQ, on campus), weight, measured size. */
  fastify.patch("/orders/:id/logistics", { preHandler: fastify.requirePermission("shipments.manage") }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const parsed = logisticsUpdateSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "Invalid payload" });
    const order = await fastify.prisma.order.findFirst({ where: { id, ...campusWhere(request) }, select: { id: true, shipmentId: true } });
    if (!order) return reply.code(404).send({ error: "Order not found" });
    const d = parsed.data;
    const now = new Date();
    await fastify.prisma.order.update({
      where: { id },
      data: {
        ...(d.stage === "picked_up" ? { pickedUpAt: now } : {}),
        ...(d.stage === "at_hq" ? { hqArrivedAt: now } : {}),
        ...(d.stage === "on_campus" ? { campusArrivedAt: now } : {}),
        ...(d.packageWeightKg !== undefined ? { packageWeightKg: d.packageWeightKg } : {}),
        ...(d.packageDims !== undefined ? { packageDims: d.packageDims } : {}),
        ...(d.packageSize ? { packageSize: d.packageSize } : {}),
      },
    });
    if (order.shipmentId && d.packageWeightKg !== undefined) await allocate(fastify, order.shipmentId);
    await request.audit({ action: "order.logistics", category: "order", entityType: "order", entityId: id, metadata: d });
    return reply.send({ ok: true });
  });

  // --- quotes ---------------------------------------------------------------

  fastify.get("/quotes", { preHandler: fastify.requirePermission("ops.read") }, async (request, reply) => {
    const q = request.query as { status?: string };
    const statuses = q.status === "all" ? undefined : q.status ? [q.status] : ["requested", "quoted"];
    const orders = await fastify.prisma.order.findMany({
      where: {
        ...campusWhere(request),
        quoteStatus: statuses ? { in: statuses as never } : { not: null },
      },
      orderBy: { createdAt: "asc" },
      take: 200,
      select: {
        id: true,
        status: true,
        deliveryCategory: true,
        quoteStatus: true,
        quoteAmount: true,
        quotedAt: true,
        quoteExpiresAt: true,
        quoteNote: true,
        scheduledDate: true,
        packageSize: true,
        packageWeightKg: true,
        itemDescription: true,
        merchant: true,
        externalRef: true,
        unoPickupCost: true,
        allocatedTransportCost: true,
        handlingCost: true,
        financialOverrideReason: true,
        createdAt: true,
        student: { select: { fullName: true } },
        originCheckpoint: { select: { name: true } },
        checkpoint: { select: { name: true } },
      },
    });
    return reply.send({ orders: orders.map((o) => ({ ...o, ref: orderRef(o.id) })) });
  });

  fastify.post("/orders/:id/quote", { preHandler: fastify.requirePermission("quotes.manage") }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const parsed = sendQuoteSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "Invalid payload", details: parsed.error.flatten() });
    const order = await fastify.prisma.order.findFirst({ where: { id, ...campusWhere(request) } });
    if (!order) return reply.code(404).send({ error: "Order not found" });
    if (order.paidAt || order.status === "cancelled") return reply.code(409).send({ error: "This order can't be quoted now" });
    if (!order.quoteStatus || order.quoteStatus === "accepted") return reply.code(409).send({ error: "This order isn't waiting for a price" });

    const d = parsed.data;
    const cfg = await loadDeliveryConfig(fastify.prisma);
    const cost = d.unoPickupCost + d.transportCost + d.handlingCost;
    const floor = minimumPrice(cost, cfg.targetMarginPct);
    let override: string | null = null;
    if (!coversMargin(d.amount, cost, cfg.targetMarginPct)) {
      if (!hasPermission(request.user?.staffRole, "finance.override")) {
        return reply.code(403).send({ error: `GH₵${d.amount.toFixed(2)} is under the GH₵${floor.toFixed(2)} floor. Only the owner or an accountant can approve it.`, code: "below_margin", floor });
      }
      if (!d.overrideReason) return reply.code(400).send({ error: `Under the GH₵${floor.toFixed(2)} floor. Give a reason to approve it.`, code: "below_margin", floor });
      override = d.overrideReason;
    }
    const now = new Date();
    await fastify.prisma.order.update({
      where: { id },
      data: {
        quoteStatus: "quoted",
        quoteAmount: d.amount,
        quoteNote: d.note ?? null,
        quotedAt: now,
        quoteExpiresAt: new Date(now.getTime() + QUOTE_TTL_HOURS * 3600_000),
        quotedById: request.user!.id,
        unoPickupCost: d.unoPickupCost,
        allocatedTransportCost: d.transportCost,
        handlingCost: d.handlingCost,
        financialApprovedAt: now,
        financialApprovedById: request.user!.id,
        financialOverrideReason: override,
      },
    });
    await request.audit({
      action: override ? "quote.sent_override" : "quote.sent",
      category: "order",
      entityType: "order",
      entityId: id,
      metadata: { amount: d.amount, cost, floor, marginPct: cfg.targetMarginPct, override },
    });
    await pushToProfiles({
      fastify,
      log: request.log,
      profileIds: [order.studentId],
      payload: {
        title: "Your Priority price is ready",
        body: `GH₵${d.amount.toFixed(2)} for ${order.scheduledDate.toISOString().slice(0, 10)}. Accept it in the app within ${QUOTE_TTL_HOURS} hours.`,
        data: { type: "quote_ready", orderId: id },
      },
    });
    return reply.send({ ok: true, floor });
  });

  /** Sign off an order's numbers. Below cost + margin needs `finance.override` and a reason. */
  fastify.post("/orders/:id/financial-approve", { preHandler: fastify.requirePermission("shipments.manage") }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const parsed = financialApproveSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "Invalid payload" });
    const order = await fastify.prisma.order.findFirst({ where: { id, ...campusWhere(request) }, select: ECON_SELECT });
    if (!order) return reply.code(404).send({ error: "Order not found" });
    const cfg = await loadDeliveryConfig(fastify.prisma);
    const e = econOf(order);
    if (!coversMargin(e.revenue, e.cost, cfg.targetMarginPct)) {
      if (!hasPermission(request.user?.staffRole, "finance.override")) {
        return reply.code(403).send({ error: "This order misses the target margin. Only the owner or an accountant can approve it.", code: "below_margin" });
      }
      if (!parsed.data.overrideReason) return reply.code(400).send({ error: "Give a reason to approve below the margin.", code: "below_margin" });
    }
    await fastify.prisma.order.update({
      where: { id },
      data: { financialApprovedAt: new Date(), financialApprovedById: request.user!.id, financialOverrideReason: parsed.data.overrideReason ?? null },
    });
    await request.audit({ action: "order.financial_approved", category: "order", entityType: "order", entityId: id, metadata: { ...e, override: parsed.data.overrideReason ?? null } });
    return reply.send({ ok: true, economics: e });
  });

  // --- reporting ------------------------------------------------------------

  /** Revenue, costs and profit by delivery category and by shipment, for a period. */
  fastify.get("/profit", { preHandler: fastify.requirePermission("payments.read") }, async (request, reply) => {
    const q = request.query as { from?: string; to?: string };
    const from = q.from ? new Date(q.from) : new Date(Date.now() - 30 * 86400_000);
    const to = q.to ? new Date(q.to) : new Date();
    const orders = await fastify.prisma.order.findMany({
      where: { ...campusWhere(request), isTest: false, paidAt: { not: null }, scheduledDate: { gte: from, lte: to } },
      select: ECON_SELECT,
    });
    const by = (cat: string) => sumEconomics(orders.filter((o) => o.deliveryCategory === cat).map(econOf));
    const missingInvoice = orders.filter((o) => o.deliveryCategory === "standard" && o.allocatedTransportCost == null).length;
    return reply.send({
      from: from.toISOString().slice(0, 10),
      to: to.toISOString().slice(0, 10),
      total: sumEconomics(orders.map(econOf)),
      standard: by("standard"),
      priority: by("priority"),
      ordersWithoutTransportCost: missingInvoice,
    });
  });
}
