import {
  discoverQuerySchema,
  invitationBoxSchema,
  sendInvitationSchema,
  updateAvailabilitySchema,
} from "@veya/shared";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { AppContext } from "../../lib/context";
import { validate } from "../../lib/errors";
import { HOUR, limit, MIN } from "../../lib/limits";
import { authGuard } from "../auth/session";
import { notifierFor } from "../notifications/notifier";
import { createUserService } from "../users/service";
import { getAvailability, setAvailability } from "./availability";
import { discover } from "./discovery";
import { createInvitationService } from "./invitations";

const idParam = z.object({ id: z.uuid() });

export async function meetRoutes(app: FastifyInstance, ctx: AppContext) {
  const { env, db } = ctx;
  const users = createUserService(ctx);
  const avatarUrl = (u: string, k: string | null) =>
    k ? `/v1/users/${u}/avatar?v=${k.split("/").pop()?.slice(0, 8)}` : null;
  const voiceUrl = (u: string, k: string | null) =>
    k ? `/v1/users/${u}/voice-intro?v=${k.split("/").pop()?.slice(0, 8)}` : null;
  const invites = createInvitationService(db, users, avatarUrl, notifierFor(ctx));
  const me = (req: FastifyRequest) => req.auth as NonNullable<typeof req.auth>;
  // Meeting people needs a confirmed email: it raises the cost of throw-away accounts used for harassment.
  const verified = { preHandler: authGuard({ requireVerifiedEmail: true }) };
  const active = { preHandler: authGuard() };

  app.get("/v1/discover", { ...verified, ...limit(env, 60, MIN, true) }, async (req) =>
    discover(db, me(req).userId, validate(discoverQuerySchema, req.query), { avatarUrl, voiceUrl }),
  );

  app.get("/v1/me/availability", active, async (req) => ({
    availability: await getAvailability(db, me(req).userId),
  }));
  app.patch("/v1/me/availability", { ...active, ...limit(env, 60, HOUR, true) }, async (req) => ({
    availability: await setAvailability(
      db,
      me(req).userId,
      validate(updateAvailabilitySchema, req.body),
    ),
  }));

  app.post(
    "/v1/invitations",
    { ...verified, ...limit(env, 30, HOUR, true) },
    async (req, reply) => {
      const body = validate(sendInvitationSchema, req.body);
      const invitation = await invites.send(me(req).userId, body);
      return reply.code(201).send({ invitation });
    },
  );

  app.get("/v1/invitations", active, async (req) => {
    const q = (req.query ?? {}) as { box?: string; cursor?: string; limit?: string };
    const box = validate(invitationBoxSchema, q.box ?? "received");
    const n = Math.min(50, Math.max(1, Number(q.limit) || 20));
    return invites.list(me(req).userId, box, q.cursor?.slice(0, 300), n);
  });
  app.get("/v1/invitations/summary", active, async (req) => ({
    received: await invites.pendingReceivedCount(me(req).userId),
  }));

  for (const action of ["accept", "decline", "cancel"] as const) {
    app.post(
      `/v1/invitations/:id/${action}`,
      { ...active, ...limit(env, 60, HOUR, true) },
      async (req, reply) => {
        await invites[action](me(req).userId, validate(idParam, req.params).id);
        return reply.code(204).send();
      },
    );
  }
}
