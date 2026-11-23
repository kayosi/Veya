import {
  importVoiceIntroSchema,
  updatePreferencesSchema,
  updateProfileSchema,
  updateUsernameSchema,
} from "@veya/shared";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { AppContext } from "../../lib/context";
import { AppError, validate } from "../../lib/errors";
import { HOUR, limit, MIN } from "../../lib/limits";
import { authGuard } from "../auth/session";
import { listConnections, removeFollower } from "../users/graph";
import { createUserService } from "../users/service";

export async function meRoutes(app: FastifyInstance, ctx: AppContext) {
  const { env } = ctx;
  const users = createUserService(ctx);
  const avatarUrl = (u: string, k: string | null) =>
    k ? `/v1/users/${u}/avatar?v=${k.split("/").pop()?.slice(0, 8)}` : null;
  const me = (req: FastifyRequest) => req.auth as NonNullable<typeof req.auth>;
  const signedIn = { preHandler: authGuard({ allowPendingDeletion: true }) };
  const active = { preHandler: authGuard() };
  const upload = { bodyLimit: 6 * 1024 * 1024 };

  const readFile = async (req: FastifyRequest): Promise<Buffer> => {
    const file = await req.file();
    if (!file)
      throw new AppError("VALIDATION_ERROR", "The request is invalid.", [
        { path: "file", message: "Choose a file." },
      ]);
    return file.toBuffer(); // throws a 413 if the file exceeds the multipart size limit
  };

  app.get("/v1/me", signedIn, async (req) => ({ user: await users.getMe(me(req).userId) }));

  app.patch("/v1/me/profile", active, async (req) => {
    await users.updateProfile(me(req).userId, validate(updateProfileSchema, req.body));
    return { user: await users.getMe(me(req).userId) };
  });

  app.put("/v1/me/username", { ...active, ...limit(env, 10, HOUR, true) }, async (req) => {
    await users.changeUsername(me(req).userId, validate(updateUsernameSchema, req.body).username);
    return { user: await users.getMe(me(req).userId) };
  });

  app.get("/v1/me/preferences", active, async (req) => ({
    preferences: (await users.getMe(me(req).userId)).preferences,
  }));
  app.patch("/v1/me/preferences", active, async (req) => {
    await users.updatePreferences(me(req).userId, validate(updatePreferencesSchema, req.body));
    return { preferences: (await users.getMe(me(req).userId)).preferences };
  });

  app.post("/v1/me/onboarding/complete", active, async (req) => {
    await users.completeOnboarding(me(req).userId, me(req).emailVerified);
    return { user: await users.getMe(me(req).userId) };
  });

  // ── Media ──────────────────────────────────────────────────────────────
  app.put("/v1/me/avatar", { ...active, ...upload, ...limit(env, 20, HOUR, true) }, async (req) => {
    await users.setAvatar(me(req).userId, await readFile(req));
    return { user: await users.getMe(me(req).userId) };
  });
  app.delete("/v1/me/avatar", active, async (req) => {
    await users.removeAvatar(me(req).userId);
    return { user: await users.getMe(me(req).userId) };
  });
  app.put(
    "/v1/me/voice-intro",
    { ...active, ...upload, ...limit(env, 20, HOUR, true) },
    async (req) => {
      await users.setVoiceIntro(me(req).userId, await readFile(req), "natural");
      return { user: await users.getMe(me(req).userId) };
    },
  );
  app.post(
    "/v1/me/voice-intro/import",
    { ...active, ...limit(env, 20, HOUR, true) },
    async (req) => {
      await users.importVoiceIntro(
        me(req).userId,
        validate(importVoiceIntroSchema, req.body).savedId,
      );
      return { user: await users.getMe(me(req).userId) };
    },
  );
  app.delete("/v1/me/voice-intro", active, async (req) => {
    await users.removeVoiceIntro(me(req).userId);
    return { user: await users.getMe(me(req).userId) };
  });

  // ── Social lists ───────────────────────────────────────────────────────
  const pageQuery = (q: unknown) => {
    const { cursor, limit: l } = (q ?? {}) as { cursor?: string; limit?: string };
    const n = Math.min(50, Math.max(1, Number(l) || 20));
    return { cursor: cursor?.slice(0, 512), limit: n };
  };
  app.get("/v1/me/blocks", active, async (req) => {
    const { cursor, limit: l } = pageQuery(req.query);
    return users.listPeople(me(req).userId, "blocks", me(req).userId, cursor, l);
  });
  app.get("/v1/me/mutuals", active, async (req) => {
    const { cursor, limit: l } = pageQuery(req.query);
    return listConnections(ctx.db, avatarUrl, me(req).userId, "mutuals", me(req).userId, cursor, l);
  });
  app.delete<{ Params: { username: string } }>(
    "/v1/me/followers/:username",
    { ...active, ...limit(env, 120, HOUR, true) },
    async (req, reply) => {
      const row = await users.findByUsername(req.params.username);
      if (row) await removeFollower(ctx.db, me(req).userId, row.p.userId);
      return reply.code(204).send();
    },
  );
  app.get("/v1/me/follow-requests", active, async (req) => {
    const { cursor, limit: l } = pageQuery(req.query);
    return users.listPeople(me(req).userId, "requests", me(req).userId, cursor, l);
  });
  for (const action of ["accept", "decline"] as const) {
    app.post<{ Params: { username: string } }>(
      `/v1/me/follow-requests/:username/${action}`,
      active,
      async (req, reply) => {
        await users.answerRequest(me(req).userId, req.params.username, action === "accept");
        return reply.code(204).send();
      },
    );
  }

  app.get("/v1/interests", { config: { rateLimit: { max: 60, timeWindow: MIN } } }, async () => ({
    items: await users.listInterests(),
  }));
}
