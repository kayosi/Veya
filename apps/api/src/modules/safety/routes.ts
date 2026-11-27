import {
  appealCreateSchema,
  decideAppealSchema,
  resolveReportSchema,
  staffReportsQuerySchema,
  suspendedAppealSchema,
} from "@veya/shared";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { AppContext } from "../../lib/context";
import { AppError, validate } from "../../lib/errors";
import { HOUR, limit, MIN } from "../../lib/limits";
import { authGuard } from "../auth/session";
import { createSafetyService } from "./service";

const idParam = z.object({ id: z.uuid() });
const userParam = z.object({ username: z.string().min(1).max(40) });

export async function safetyRoutes(app: FastifyInstance, ctx: AppContext) {
  const { env } = ctx;
  const svc = createSafetyService(ctx);
  const guard = { preHandler: authGuard() };
  const me = (req: FastifyRequest) => {
    if (req.auth?.status !== "active") throw new AppError("UNAUTHENTICATED", "Please sign in.");
    return req.auth.userId;
  };
  const noStore = { "cache-control": "private, no-store" };

  // ── Muting ──
  app.get("/v1/me/mutes", { ...guard, ...limit(env, 60, MIN, true) }, async (req, reply) => {
    reply.headers(noStore);
    return { items: await svc.listMutes(me(req)) };
  });
  app.put(
    "/v1/users/:username/mute",
    { ...guard, ...limit(env, 60, MIN, true) },
    async (req, reply) => {
      const { username } = validate(userParam, req.params);
      await svc.mute(me(req), username);
      return reply.code(204).send();
    },
  );
  app.delete(
    "/v1/users/:username/mute",
    { ...guard, ...limit(env, 60, MIN, true) },
    async (req, reply) => {
      const { username } = validate(userParam, req.params);
      await svc.unmute(me(req), username);
      return reply.code(204).send();
    },
  );

  // ── Your own standing and appeals ──
  app.get("/v1/me/standing", { ...guard, ...limit(env, 60, MIN, true) }, async (req, reply) => {
    reply.headers(noStore);
    return svc.standing(me(req));
  });
  app.post("/v1/me/appeals", { ...guard, ...limit(env, 10, HOUR, true) }, async (req, reply) => {
    const b = validate(appealCreateSchema, req.body);
    return reply.code(201).send({ appeal: await svc.appeal(me(req), b.actionId, b.message) });
  });
  // No session: a suspended person proves who they are with their credentials (same lockout as sign-in).
  app.post("/v1/appeals/suspended", limit(env, 5, HOUR), async (req, reply) => {
    const b = validate(suspendedAppealSchema, req.body);
    await svc.appealSuspended(b.email.toLowerCase(), b.password, b.message);
    return reply.code(202).send({ ok: true });
  });

  // ── Staff. Anyone who isn't staff gets 404, exactly as for a route that does not exist. ──
  // The staff check runs before any validation, so a non-staff caller learns nothing, not even what a body should look like.
  const staffGuard = async (req: FastifyRequest) => {
    await authGuard()(req);
    await svc.requireStaff(me(req));
  };
  const staff = { preHandler: staffGuard, ...limit(env, 240, MIN, true) };
  app.get("/v1/staff/me", { ...guard, ...limit(env, 60, MIN, true) }, async (req, reply) => {
    reply.headers(noStore);
    return { role: await svc.staffRole(me(req)) };
  });
  app.get("/v1/staff/reports", staff, async (req, reply) => {
    const q = validate(staffReportsQuerySchema, req.query ?? {});
    reply.headers(noStore);
    return svc.listReports(me(req), q);
  });
  app.get("/v1/staff/reports/:id", staff, async (req, reply) => {
    const { id } = validate(idParam, req.params);
    const staffId = me(req);
    const d = await svc.reportDetail(staffId, id);
    req.log.info({ staffId, reportId: id }, "staff opened report");
    reply.headers(noStore);
    return d;
  });
  app.get("/v1/staff/reports/:id/audio", staff, async (req, reply) => {
    const { id } = validate(idParam, req.params);
    const staffId = me(req);
    const data = await svc.evidenceAudio(staffId, id);
    req.log.info({ staffId, reportId: id }, "staff played evidence audio");
    return reply
      .headers({ ...noStore, "content-type": "audio/mpeg", "x-content-type-options": "nosniff" })
      .send(data);
  });
  app.post("/v1/staff/reports/:id/resolve", staff, async (req) => {
    const { id } = validate(idParam, req.params);
    const body = validate(resolveReportSchema, req.body);
    const staffId = me(req);
    const r = await svc.resolveReport(staffId, id, body);
    req.log.warn({ staffId, reportId: id, outcome: body.outcome }, "staff decision");
    return r;
  });
  app.get("/v1/staff/appeals", staff, async (req, reply) => {
    reply.headers(noStore);
    return { items: await svc.listAppeals(me(req)) };
  });
  app.post("/v1/staff/appeals/:id/decide", staff, async (req, reply) => {
    const { id } = validate(idParam, req.params);
    const b = validate(decideAppealSchema, req.body);
    const staffId = me(req);
    await svc.decideAppeal(staffId, id, b.decision, b.note);
    req.log.warn({ staffId, appealId: id, decision: b.decision }, "staff appeal decision");
    return reply.code(204).send();
  });
}
