import { usernameSchema } from "@veya/shared";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { AppContext } from "../../lib/context";
import { AppError, validate } from "../../lib/errors";
import { HOUR, limit, MIN } from "../../lib/limits";
import { parseRange } from "../../lib/media";
import { authGuard } from "../auth/session";
import { listConnections } from "./graph";
import { createUserService } from "./service";

export async function userRoutes(app: FastifyInstance, ctx: AppContext) {
  const { env } = ctx;
  const users = createUserService(ctx);
  const viewer = (req: FastifyRequest) => req.auth?.userId ?? null;
  const active = { preHandler: authGuard() };
  const verified = { preHandler: authGuard({ requireVerifiedEmail: true }) };
  const name = (req: FastifyRequest) =>
    validate(usernameSchema, (req.params as { username: string }).username);
  const NOT_FOUND = () => new AppError("NOT_FOUND", "That person doesn't exist.");

  // A signed-out visitor to a pending-deletion account must still be treated as a normal viewer.
  const effectiveViewer = (req: FastifyRequest) =>
    req.auth?.status === "active" ? viewer(req) : null;

  app.get(
    "/v1/usernames/:username/available",
    { config: { rateLimit: { max: 60, timeWindow: MIN } } },
    async (req) => ({
      available: await users.usernameAvailable(name(req)),
    }),
  );

  app.get(
    "/v1/users/:username",
    { config: { rateLimit: { max: 120, timeWindow: MIN } } },
    async (req) => {
      const r = await users.viewProfile(effectiveViewer(req), name(req));
      if (!r) throw NOT_FOUND();
      return { profile: r.dto };
    },
  );

  async function sendMedia(req: FastifyRequest, reply: FastifyReply, kind: "avatar" | "voice") {
    const data = await users.mediaFor(effectiveViewer(req), name(req), kind);
    if (!data) throw NOT_FOUND();
    reply
      .header("cache-control", "private, max-age=300")
      .header("x-content-type-options", "nosniff")
      .header("cross-origin-resource-policy", "cross-origin")
      .header("content-type", kind === "avatar" ? "image/webp" : "audio/mpeg")
      .header("accept-ranges", "bytes");
    if (kind === "voice") {
      const range = parseRange(req.headers.range, data.length);
      if (range === "invalid")
        return reply.code(416).header("content-range", `bytes */${data.length}`).send();
      if (range) {
        return reply
          .code(206)
          .header("content-range", `bytes ${range.start}-${range.end}/${data.length}`)
          .send(data.subarray(range.start, range.end + 1));
      }
    }
    return reply.send(data);
  }
  app.get(
    "/v1/users/:username/avatar",
    { config: { rateLimit: { max: 300, timeWindow: MIN } } },
    (req, reply) => sendMedia(req, reply, "avatar"),
  );
  app.get(
    "/v1/users/:username/voice-intro",
    { config: { rateLimit: { max: 120, timeWindow: MIN } } },
    (req, reply) => sendMedia(req, reply, "voice"),
  );

  const avatarUrl = (u: string, k: string | null) =>
    k ? `/v1/users/${u}/avatar?v=${k.split("/").pop()?.slice(0, 8)}` : null;
  // followers / following of a person, and the people you both follow. All need the profile's full access.
  const lists = ["followers", "following", "shared"] as const;
  for (const kind of lists) {
    app.get(
      `/v1/users/:username/${kind}`,
      kind === "shared"
        ? { ...active, ...limit(env, 60, MIN, true) }
        : { config: { rateLimit: { max: 60, timeWindow: MIN } } },
      async (req) => {
        const v = effectiveViewer(req);
        const target = await users.viewProfile(v, name(req));
        if (!target) throw NOT_FOUND();
        if (target.access !== "full")
          throw new AppError("FORBIDDEN", "This person's connections are private.");
        const row = await users.findByUsername(name(req));
        const q = (req.query ?? {}) as { cursor?: string; limit?: string };
        return listConnections(
          ctx.db,
          avatarUrl,
          v,
          kind,
          (row as NonNullable<typeof row>).p.userId,
          q.cursor?.slice(0, 512),
          Math.min(50, Math.max(1, Number(q.limit) || 20)),
        );
      },
    );
  }

  const social = { ...verified, ...limit(env, 120, HOUR, true) };
  app.post("/v1/users/:username/follow", social, async (req, reply) => {
    const state = await users.follow((req.auth as NonNullable<typeof req.auth>).userId, name(req));
    return reply.code(200).send({ status: state });
  });
  app.delete(
    "/v1/users/:username/follow",
    { ...active, ...limit(env, 120, HOUR, true) },
    async (req, reply) => {
      await users.unfollow((req.auth as NonNullable<typeof req.auth>).userId, name(req));
      return reply.code(204).send();
    },
  );
  app.post(
    "/v1/users/:username/block",
    { ...active, ...limit(env, 120, HOUR, true) },
    async (req, reply) => {
      await users.block((req.auth as NonNullable<typeof req.auth>).userId, name(req));
      return reply.code(204).send();
    },
  );
  app.delete(
    "/v1/users/:username/block",
    { ...active, ...limit(env, 120, HOUR, true) },
    async (req, reply) => {
      await users.unblock((req.auth as NonNullable<typeof req.auth>).userId, name(req));
      return reply.code(204).send();
    },
  );
}
