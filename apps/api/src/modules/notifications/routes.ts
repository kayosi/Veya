import {
  notificationListQuerySchema,
  pushSubscribeSchema,
  pushUnsubscribeSchema,
} from "@veya/shared";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { AppContext } from "../../lib/context";
import { AppError, validate } from "../../lib/errors";
import { HOUR, limit, MIN } from "../../lib/limits";
import { authGuard } from "../auth/session";
import { allowedEndpoint, pushFor } from "./push";
import { createNotificationService } from "./service";

const idParam = z.object({ id: z.uuid() });

export async function notificationRoutes(app: FastifyInstance, ctx: AppContext) {
  const { env } = ctx;
  const svc = createNotificationService(ctx);
  const push = pushFor(ctx);
  const guard = { preHandler: authGuard() };
  const me = (req: FastifyRequest) => {
    if (req.auth?.status !== "active") throw new AppError("UNAUTHENTICATED", "Please sign in.");
    return req.auth.userId;
  };

  app.get("/v1/notifications", { ...guard, ...limit(env, 120, MIN, true) }, async (req, reply) => {
    const q = validate(notificationListQuerySchema, req.query ?? {});
    reply.header("cache-control", "private, no-store");
    return svc.list(me(req), q);
  });
  app.get(
    "/v1/notifications/unread-count",
    { ...guard, ...limit(env, 240, MIN, true) },
    async (req, reply) => {
      reply.header("cache-control", "private, no-store");
      return { unread: await svc.unread(me(req)) };
    },
  );
  app.post(
    "/v1/notifications/read-all",
    { ...guard, ...limit(env, 60, MIN, true) },
    async (req) => ({
      unread: await svc.markAllRead(me(req)),
    }),
  );
  app.post(
    "/v1/notifications/:id/read",
    { ...guard, ...limit(env, 240, MIN, true) },
    async (req) => {
      const { id } = validate(idParam, req.params);
      return { unread: await svc.markRead(me(req), id) };
    },
  );

  // ── Web Push (real only when VAPID keys are configured) ─────────────────
  app.get("/v1/push/config", limit(env, 60, MIN), async (_req, reply) => {
    reply.header("cache-control", "public, max-age=300");
    return push.config();
  });
  app.post(
    "/v1/push/subscriptions",
    { ...guard, ...limit(env, 30, HOUR, true) },
    async (req, reply) => {
      const b = validate(pushSubscribeSchema, req.body);
      if (!push.config().enabled)
        throw new AppError("NOT_FOUND", "Push notifications aren't set up on this server.");
      if (!allowedEndpoint(b.endpoint))
        throw new AppError("VALIDATION_ERROR", "That push service isn't supported.");
      await push.subscribe(me(req), b.endpoint);
      return reply.code(201).send({ subscribed: true });
    },
  );
  app.delete(
    "/v1/push/subscriptions",
    { ...guard, ...limit(env, 30, HOUR, true) },
    async (req, reply) => {
      const b = validate(pushUnsubscribeSchema, req.body);
      await push.unsubscribe(me(req), b.endpoint);
      return reply.code(204).send();
    },
  );
}
