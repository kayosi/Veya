import {
  banMemberSchema,
  communityListQuerySchema,
  createCommunitySchema,
  inviteMemberSchema,
  memberListQuerySchema,
  memberSettingsSchema,
  modLogQuerySchema,
  removePostSchema,
  setMemberRoleSchema,
  slugSchema,
  updateCommunitySchema,
} from "@veya/shared";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { AppContext } from "../../lib/context";
import { AppError, validate } from "../../lib/errors";
import { HOUR, limit, MIN } from "../../lib/limits";
import { authGuard } from "../auth/session";
import { createCommunityService } from "./service";

const slugParam = z.object({ slug: slugSchema });
const memberParam = z.object({ slug: slugSchema, username: z.string().min(1).max(40) });
const postParam = z.object({ slug: slugSchema, postId: z.uuid() });

export async function communityRoutes(app: FastifyInstance, ctx: AppContext) {
  const { env } = ctx;
  const svc = createCommunityService(ctx);
  const verified = { preHandler: authGuard({ requireVerifiedEmail: true }) };
  const viewer = (req: FastifyRequest) => (req.auth?.status === "active" ? req.auth.userId : null);
  const me = (req: FastifyRequest) => {
    const v = viewer(req);
    if (!v) throw new AppError("UNAUTHENTICATED", "Please sign in.");
    return v;
  };
  const slug = (req: FastifyRequest) => validate(slugParam, req.params).slug;

  app.get("/v1/communities", limit(env, 120, MIN), async (req, reply) => {
    const q = validate(communityListQuerySchema, req.query ?? {});
    reply.header("cache-control", "private, no-store");
    return svc.list(viewer(req), q);
  });
  app.post(
    "/v1/communities",
    { ...verified, ...limit(env, 10, HOUR, true) },
    async (req, reply) => {
      const b = validate(createCommunitySchema, req.body);
      return reply.code(201).send({ community: await svc.create(me(req), b) });
    },
  );
  app.get("/v1/communities/:slug", limit(env, 120, MIN), async (req, reply) => {
    reply.header("cache-control", "private, no-store");
    return { community: await svc.get(viewer(req), slug(req)) };
  });
  app.patch(
    "/v1/communities/:slug",
    { ...verified, ...limit(env, 60, HOUR, true) },
    async (req) => {
      const b = validate(updateCommunitySchema, req.body);
      return { community: await svc.update(me(req), slug(req), b) };
    },
  );
  app.post(
    "/v1/communities/:slug/join",
    { ...verified, ...limit(env, 60, HOUR, true) },
    async (req) => ({
      community: await svc.join(me(req), slug(req)),
    }),
  );
  app.post(
    "/v1/communities/:slug/leave",
    { ...verified, ...limit(env, 60, HOUR, true) },
    async (req, reply) => {
      await svc.leave(me(req), slug(req));
      return reply.code(204).send();
    },
  );
  app.patch(
    "/v1/communities/:slug/me",
    { ...verified, ...limit(env, 60, HOUR, true) },
    async (req) => {
      const b = validate(memberSettingsSchema, req.body);
      return { community: await svc.setMemberSettings(me(req), slug(req), b) };
    },
  );
  app.get(
    "/v1/communities/:slug/members",
    { ...verified, ...limit(env, 120, MIN, true) },
    async (req, reply) => {
      const q = validate(memberListQuerySchema, req.query ?? {});
      reply.header("cache-control", "private, no-store");
      return svc.members(me(req), slug(req), q);
    },
  );

  // ── Moderation: every route re-checks the caller's role on the server ──
  app.post(
    "/v1/communities/:slug/invitations",
    { ...verified, ...limit(env, 60, HOUR, true) },
    async (req, reply) => {
      const b = validate(inviteMemberSchema, req.body);
      await svc.invite(me(req), slug(req), b.username);
      return reply.code(204).send();
    },
  );
  app.post(
    "/v1/communities/:slug/requests/:username/approve",
    { ...verified, ...limit(env, 120, HOUR, true) },
    async (req, reply) => {
      const p = validate(memberParam, req.params);
      await svc.decide(me(req), p.slug, p.username, true);
      return reply.code(204).send();
    },
  );
  app.post(
    "/v1/communities/:slug/requests/:username/deny",
    { ...verified, ...limit(env, 120, HOUR, true) },
    async (req, reply) => {
      const p = validate(memberParam, req.params);
      await svc.decide(me(req), p.slug, p.username, false);
      return reply.code(204).send();
    },
  );
  app.put(
    "/v1/communities/:slug/members/:username/role",
    { ...verified, ...limit(env, 60, HOUR, true) },
    async (req, reply) => {
      const p = validate(memberParam, req.params);
      const b = validate(setMemberRoleSchema, req.body);
      await svc.setRole(me(req), p.slug, p.username, b.role);
      return reply.code(204).send();
    },
  );
  app.post(
    "/v1/communities/:slug/transfer",
    { ...verified, ...limit(env, 10, HOUR, true) },
    async (req, reply) => {
      const b = validate(inviteMemberSchema, req.body);
      await svc.transfer(me(req), slug(req), b.username);
      return reply.code(204).send();
    },
  );
  app.delete(
    "/v1/communities/:slug/members/:username",
    { ...verified, ...limit(env, 120, HOUR, true) },
    async (req, reply) => {
      const p = validate(memberParam, req.params);
      await svc.sanction(me(req), p.slug, p.username, "remove", "");
      return reply.code(204).send();
    },
  );
  app.put(
    "/v1/communities/:slug/bans/:username",
    { ...verified, ...limit(env, 120, HOUR, true) },
    async (req, reply) => {
      const p = validate(memberParam, req.params);
      const b = validate(banMemberSchema, req.body ?? {});
      await svc.sanction(me(req), p.slug, p.username, "ban", b.reason);
      return reply.code(204).send();
    },
  );
  app.delete(
    "/v1/communities/:slug/bans/:username",
    { ...verified, ...limit(env, 120, HOUR, true) },
    async (req, reply) => {
      const p = validate(memberParam, req.params);
      await svc.sanction(me(req), p.slug, p.username, "unban", "");
      return reply.code(204).send();
    },
  );
  app.post(
    "/v1/communities/:slug/posts/:postId/remove",
    { ...verified, ...limit(env, 120, HOUR, true) },
    async (req, reply) => {
      const p = validate(postParam, req.params);
      const b = validate(removePostSchema, req.body);
      await svc.removePost(me(req), p.slug, p.postId, b.reason);
      return reply.code(204).send();
    },
  );
  app.get(
    "/v1/communities/:slug/moderation-log",
    { ...verified, ...limit(env, 60, MIN, true) },
    async (req, reply) => {
      const q = validate(modLogQuerySchema, req.query ?? {});
      reply.header("cache-control", "private, no-store");
      return svc.modLog(me(req), slug(req), q);
    },
  );
}
