import { DEFAULT_DELIVERY_FEE_GHS, SIZE_INFO, priorityDays } from "@wave/shared";
import { loadDeliveryConfig } from "../delivery/config";
import type { FastifyInstance } from "fastify";
import { createCheckpointSchema, updateCheckpointSchema } from "@wave/shared";
import { inCampus, outsideCampus } from "../../lib/scope";

// Covers both /universities and /checkpoints per Wave_Technical_Document.md Section 8.3.
export async function universityRoutes(fastify: FastifyInstance) {
  fastify.get("/universities", async (_request, reply) => {
    const universities = await fastify.prisma.university.findMany({ where: { isActive: true } });
    return reply.send({ universities });
  });

  fastify.get("/universities/:id/checkpoints", async (request, reply) => {
    const { id } = request.params as { id: string };
    // Each checkpoint carries its zone, if any: that is how the app tells a
    // city pickup point from a campus drop-off, and what it quotes the fee from.
    const checkpoints = await fastify.prisma.checkpoint.findMany({
      where: { universityId: id, isActive: true },
      include: { zone: { select: { id: true, code: true, name: true, deliveryFee: true, isActive: true } } },
      orderBy: [{ zone: { sortOrder: "asc" } }, { name: "asc" }],
    });
    return reply.send({
      checkpoints: checkpoints.filter((c) => !c.zone || c.zone.isActive),
    });
  });

  /**
   * Public prices and schedule: each package size, the base fee, and the
   * Standard / Priority days (owner, 2026-12-09). Zones carry no price.
   */
  fastify.get("/pricing", async (_request, reply) => {
    const [base, cfg] = await Promise.all([
      fastify.prisma.platformConfig.findUnique({ where: { key: "delivery_fee_base" } }),
      loadDeliveryConfig(fastify.prisma),
    ]);
    return reply.send({
      baseFee: Number(base?.value ?? DEFAULT_DELIVERY_FEE_GHS),
      sizes: SIZE_INFO.map((x) => ({
        key: x.key,
        label: x.label,
        nickname: x.nickname,
        dims: x.dims,
        maxKg: x.maxKg,
        price: cfg.sizePrice[x.key] ?? x.defaultPrice,
      })),
      schedule: { standardDays: cfg.schedule.standardDays, cutoffHour: cfg.schedule.cutoffHour, priorityDays: priorityDays(cfg.schedule) },
    });
  });

  fastify.get("/zones", async (_request, reply) => {
    const zones = await fastify.prisma.zone.findMany({
      where: { isActive: true },
      orderBy: { sortOrder: "asc" },
    });
    return reply.send({ zones });
  });

  fastify.post(
    "/checkpoints",
    { preHandler: [fastify.authenticate, fastify.requirePermission("checkpoints.manage")] },
    async (request, reply) => {
      const parsed = createCheckpointSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: "Invalid payload", details: parsed.error.flatten() });
      }
      if (!inCampus(request, parsed.data.universityId)) {
        return reply.code(403).send({ error: "You can only add checkpoints at your own campus" });
      }
      const checkpoint = await fastify.prisma.checkpoint.create({ data: parsed.data });
      return reply.code(201).send({ checkpoint });
    },
  );

  fastify.put(
    "/checkpoints/:id",
    { preHandler: [fastify.authenticate, fastify.requirePermission("checkpoints.manage")] },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const parsed = updateCheckpointSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: "Invalid payload", details: parsed.error.flatten() });
      }
      const existing = await fastify.prisma.checkpoint.findUnique({ where: { id }, select: { universityId: true } });
      if (!existing || !inCampus(request, existing.universityId)) return outsideCampus(reply, "Checkpoint not found");
      const checkpoint = await fastify.prisma.checkpoint.update({ where: { id }, data: parsed.data });
      return reply.send({ checkpoint });
    },
  );
}
