import type { FastifyInstance } from "fastify";
import type { AppContext } from "../../lib/context";
import { AppError } from "../../lib/errors";
import { limit, MIN } from "../../lib/limits";
import { engineToken } from "../../lib/voice-engine";
import { authGuard } from "../auth/session";

const TTL_SECONDS = 1800;

/**
 * The voice engine has no accounts. This hands a signed-in, email-verified person a short-lived token that
 * names them, so the engine keeps their recordings separate from everyone else's. `token: null` means the
 * engine is in open development mode (no secret configured).
 */
export async function voiceStudioRoutes(app: FastifyInstance, ctx: AppContext) {
  const { env } = ctx;
  app.post(
    "/v1/voice-studio/token",
    { preHandler: authGuard({ requireVerifiedEmail: true }), ...limit(env, 60, MIN, true) },
    async (req, reply) => {
      if (req.auth?.status !== "active") throw new AppError("UNAUTHENTICATED", "Please sign in.");
      reply.header("cache-control", "private, no-store");
      const token = engineToken(env, req.auth.userId, TTL_SECONDS);
      return {
        token,
        expiresAt: token ? new Date(Date.now() + TTL_SECONDS * 1000).toISOString() : null,
      };
    },
  );
}
