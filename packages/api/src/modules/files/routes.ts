import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { resolveObjectPath, verifyFileToken } from "../../lib/storage";

/**
 * Serves files written by the `local` storage driver.
 *
 * Only buckets listed here can ever be read over HTTP. The audit archive is
 * deliberately absent: it is write-only from the API's point of view.
 *
 * There is no login on this route. The unguessable, expiring HMAC in the URL is
 * the credential, exactly like the signed URLs Supabase Storage handed out, so
 * an `<img src>` in the admin page can load it. The signature covers bucket,
 * key and expiry, so none of the three can be edited without invalidating it.
 */
const SERVABLE_BUCKETS = new Set(["verifications"]);

const CONTENT_TYPES: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

export async function fileRoutes(fastify: FastifyInstance) {
  fastify.get<{ Params: { bucket: string; "*": string }; Querystring: { exp?: string; sig?: string } }>(
    "/files/:bucket/*",
    async (request, reply) => {
      const { bucket } = request.params;
      const key = request.params["*"];
      const secret = fastify.config.FILES_SIGNING_SECRET;

      if (fastify.config.STORAGE_DRIVER !== "local" || !secret || !SERVABLE_BUCKETS.has(bucket)) {
        return reply.code(404).send({ error: "Not found" });
      }

      const exp = Number(request.query.exp);
      const sig = request.query.sig ?? "";
      if (!verifyFileToken(secret, bucket, key, exp, sig)) {
        return reply.code(403).send({ error: "Link is invalid or has expired" });
      }

      const target = resolveObjectPath(fastify.config.FILES_DIR, bucket, key);
      if (!target) return reply.code(404).send({ error: "Not found" });

      const info = await stat(target).catch(() => null);
      if (!info?.isFile()) return reply.code(404).send({ error: "Not found" });

      return (
        reply
          .header("Content-Type", CONTENT_TYPES[path.extname(target).toLowerCase()] ?? "application/octet-stream")
          .header("Content-Length", info.size)
          // helmet's default is same-origin, which would stop the admin site
          // (a different origin) from showing the image.
          .header("Cross-Origin-Resource-Policy", "cross-origin")
          .header("X-Content-Type-Options", "nosniff")
          .header("Content-Disposition", "inline")
          // The URL expires; a shared cache must not keep the ID photo past that.
          .header("Cache-Control", "private, max-age=300")
          .send(createReadStream(target))
      );
    },
  );
}
