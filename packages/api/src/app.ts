import { hubRoutes } from "./modules/hub/routes";
import { deliveryAdminRoutes, deliveryStudentRoutes } from "./modules/delivery/routes";
import { companyListRoutes } from "./modules/companyList/routes";
import { companyRoutes } from "./modules/companies/routes";
import { dispatchRoutes } from "./modules/dispatch/routes";
import Fastify, { type FastifyInstance } from "fastify";
import cors from "@fastify/cors";
import helmet from "@fastify/helmet";
import sensible from "@fastify/sensible";
import rawBody from "fastify-raw-body";
import { loadEnv, type Env } from "./config/env";
import { parseCorsOrigins } from "./config/cors";
import prismaPlugin from "./plugins/prisma";
import authPlugin from "./plugins/auth";
import watchPlugin from "./plugins/watch";
import auditPlugin from "./plugins/audit";
import rateLimitPlugin from "./plugins/rateLimit";
import sweeperPlugin from "./plugins/sweeper";
import { authRoutes } from "./modules/auth/routes";
import { profileRoutes } from "./modules/profiles/routes";
import { universityRoutes } from "./modules/checkpoints/routes";
import { shopRoutes } from "./modules/shops/routes";
import { productRoutes } from "./modules/products/routes";
import { orderRoutes } from "./modules/orders/routes";
import { paymentRoutes } from "./modules/payments/routes";
import { riderRoutes } from "./modules/riders/routes";
import { fileRoutes } from "./modules/files/routes";
import { ownAuthRoutes } from "./modules/auth/ownAuth";
import { adminRoutes } from "./modules/admin/routes";
import { notificationRoutes } from "./modules/notifications/routes";
import { suggestionRoutes } from "./modules/suggestions/routes";
import { featureRoutes, adminFeatureRoutes } from "./modules/features/routes";
import { loyaltyRoutes } from "./modules/loyalty/routes";
import { groupBasketRoutes } from "./modules/groupBaskets/routes";
import { staffRoutes } from "./modules/staff/routes";
import { serviceStatusRoutes, adminSwitchRoutes } from "./modules/switches/routes";
import { betaRoutes, adminBetaRoutes } from "./modules/beta/routes";
import { auditRoutes } from "./modules/audit/routes";
import { campusAdminRoutes } from "./modules/campusAdmins/routes";
import { refundRequestRoutes } from "./modules/refundRequests/routes";
import { growthRoutes, adminGrowthRoutes } from "./modules/growth/routes";
import { setupSentryFastify } from "./lib/sentry";

declare module "fastify" {
  interface FastifyInstance {
    config: Env;
  }
}

export function buildApp(): FastifyInstance {
  // Default 1MB body limit is too small for base64-encoded verification
  // photo uploads (see modules/riders/routes.ts POST /verification/upload).
  const env = loadEnv();
  const app = Fastify({
    logger: true,
    bodyLimit: 8 * 1024 * 1024,
    trustProxy: env.TRUST_PROXY_HOPS > 0 ? env.TRUST_PROXY_HOPS : false,
  });
  app.decorate("config", env);

  app.register(helmet);
  app.register(cors, { origin: parseCorsOrigins(env) });
  app.register(sensible);
  // Opt-in per-route via { config: { rawBody: true } } — the Paystack
  // webhook needs the exact raw request bytes to verify its HMAC signature;
  // JSON.parse -> JSON.stringify round-tripping the body is not guaranteed
  // to reproduce the original bytes Paystack actually signed.
  app.register(rawBody, { field: "rawBody", global: false, runFirst: true });

  app.register(prismaPlugin);
  app.register(rateLimitPlugin);
  app.register(watchPlugin);
  app.register(authPlugin);
  // Global hooks: every mutation and every refusal lands in audit_event.
  app.register(auditPlugin);
  // After prisma: the sweep's first tick needs `fastify.prisma` decorated.
  app.register(sweeperPlugin);

  app.get("/health", async (request, reply) => {
    try {
      await app.prisma.$queryRaw`SELECT 1`;
      return { status: "ok", env: env.NODE_ENV, db: "ok" };
    } catch (err) {
      request.log.error(err, "health check: database unreachable");
      return reply.code(503).send({ status: "degraded", env: env.NODE_ENV, db: "error" });
    }
  });

  app.register(authRoutes, { prefix: "/v1/auth" });
  app.register(ownAuthRoutes, { prefix: "/v1/auth" });
  app.register(profileRoutes, { prefix: "/v1/profile" });
  app.register(universityRoutes, { prefix: "/v1" });
  app.register(shopRoutes, { prefix: "/v1/shops" });
  app.register(productRoutes, { prefix: "/v1" });
  app.register(orderRoutes, { prefix: "/v1/orders" });
  app.register(paymentRoutes, { prefix: "/v1/payments" });
  app.register(riderRoutes, { prefix: "/v1/riders" });
  app.register(fileRoutes, { prefix: "/v1" });
  app.register(adminRoutes, { prefix: "/v1/admin" });
  app.register(notificationRoutes, { prefix: "/v1/notifications" });
  app.register(suggestionRoutes, { prefix: "/v1/shop-suggestions" });
  app.register(featureRoutes, { prefix: "/v1" });
  app.register(loyaltyRoutes, { prefix: "/v1" });
  app.register(adminFeatureRoutes, { prefix: "/v1/admin" });
  app.register(groupBasketRoutes, { prefix: "/v1/group-baskets" });
  app.register(staffRoutes, { prefix: "/v1/admin/staff" });
  app.register(serviceStatusRoutes, { prefix: "/v1" });
  app.register(adminSwitchRoutes, { prefix: "/v1/admin" });
  app.register(betaRoutes, { prefix: "/v1/beta" });
  app.register(adminBetaRoutes, { prefix: "/v1/admin" });
  app.register(auditRoutes, { prefix: "/v1/admin" });
  app.register(campusAdminRoutes, { prefix: "/v1/admin/campus-admins" });
  app.register(refundRequestRoutes, { prefix: "/v1/admin/refund-requests" });
  app.register(companyRoutes, { prefix: "/v1/admin" });
  app.register(dispatchRoutes, { prefix: "/v1/dispatch" });
  app.register(companyListRoutes, { prefix: "/v1/company-list" });
  app.register(growthRoutes, { prefix: "/v1" });
  app.register(adminGrowthRoutes, { prefix: "/v1/admin" });
  app.register(hubRoutes, { prefix: "/v1/admin" });
  app.register(deliveryStudentRoutes, { prefix: "/v1/orders" });
  app.register(deliveryAdminRoutes, { prefix: "/v1/admin" });

  setupSentryFastify(app);

  return app;
}
