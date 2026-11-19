import {
  changeEmailSchema,
  changePasswordSchema,
  emailOnlySchema,
  loginSchema,
  passwordConfirmSchema,
  registerSchema,
  resetPasswordSchema,
  tokenSchema,
} from "@veya/shared";
import type { FastifyInstance } from "fastify";
import type { AppContext } from "../../lib/context";
import { AppError, validate } from "../../lib/errors";
import { HOUR, limit, MIN } from "../../lib/limits";
import { createUserService } from "../users/service";
import { createAuthService } from "./service";
import {
  authGuard,
  clearSessionCookie,
  cookieName,
  resolveSession,
  revokeAllSessions,
  revokeSession,
  setSessionCookie,
} from "./session";

export async function authRoutes(app: FastifyInstance, ctx: AppContext) {
  const { env, db } = ctx;
  const auth = createAuthService(ctx);
  const users = createUserService(ctx);
  const needAuth = { preHandler: authGuard() };
  const GENERIC = { status: "accepted" as const };

  app.post("/v1/auth/register", limit(env, 5, HOUR), async (req, reply) => {
    await auth.register(validate(registerSchema, req.body));
    // Same body whether the email was new or already registered.
    return reply.code(202).send({ status: "verification_sent" });
  });

  app.post("/v1/auth/verify-email", limit(env, 20, HOUR), async (req, reply) => {
    await auth.verifyEmail(validate(tokenSchema, req.body).token);
    return reply.code(204).send();
  });

  app.post("/v1/auth/resend-verification", limit(env, 5, HOUR), async (req, reply) => {
    await auth.resendVerification(validate(emailOnlySchema, req.body).email);
    return reply.code(202).send(GENERIC);
  });

  app.post("/v1/auth/login", limit(env, 10, 15 * MIN), async (req, reply) => {
    const { email, password } = validate(loginSchema, req.body);
    const { userId, token, expiresAt } = await auth.login(email, password, req);
    setSessionCookie(reply, env, token, expiresAt);
    return { user: await users.getMe(userId) };
  });

  app.post("/v1/auth/logout", async (req, reply) => {
    // Always succeeds and always clears the cookie, even for an already-dead session.
    const raw = req.cookies[cookieName(env)];
    const session = raw ? await resolveSession(db, env, raw) : null;
    if (session) await revokeSession(db, session.sessionId, session.userId);
    clearSessionCookie(reply, env);
    return reply.code(204).send();
  });

  app.post("/v1/auth/forgot-password", limit(env, 5, HOUR), async (req, reply) => {
    await auth.requestPasswordReset(validate(emailOnlySchema, req.body).email);
    return reply.code(202).send(GENERIC);
  });

  app.post("/v1/auth/reset-password", limit(env, 10, HOUR), async (req, reply) => {
    const { token, password } = validate(resetPasswordSchema, req.body);
    await auth.resetPassword(token, password);
    clearSessionCookie(reply, env);
    return reply.code(204).send();
  });

  // ── Signed-in account security ─────────────────────────────────────────
  app.post(
    "/v1/auth/change-password",
    { ...needAuth, ...limit(env, 10, HOUR, true) },
    async (req, reply) => {
      const a = req.auth as NonNullable<typeof req.auth>;
      const { currentPassword, newPassword } = validate(changePasswordSchema, req.body);
      await auth.changePassword(a.userId, a.sessionId, currentPassword, newPassword);
      return reply.code(204).send();
    },
  );

  app.post(
    "/v1/auth/change-email",
    { ...needAuth, ...limit(env, 5, HOUR, true) },
    async (req, reply) => {
      const a = req.auth as NonNullable<typeof req.auth>;
      const { newEmail, password } = validate(changeEmailSchema, req.body);
      await auth.requestEmailChange(a.userId, newEmail, password);
      return reply.code(202).send(GENERIC);
    },
  );

  app.post(
    "/v1/auth/confirm-email-change",
    { ...needAuth, ...limit(env, 10, HOUR, true) },
    async (req, reply) => {
      const a = req.auth as NonNullable<typeof req.auth>;
      await auth.confirmEmailChange(validate(tokenSchema, req.body).token, a.userId);
      return reply.code(204).send();
    },
  );

  app.get("/v1/auth/sessions", needAuth, async (req) => {
    const a = req.auth as NonNullable<typeof req.auth>;
    return { items: await auth.listSessions(a.userId, a.sessionId) };
  });

  app.delete<{ Params: { id: string } }>("/v1/auth/sessions/:id", needAuth, async (req, reply) => {
    const a = req.auth as NonNullable<typeof req.auth>;
    // Scoped to the caller's own sessions: another user's id simply finds nothing.
    const done = await revokeSession(
      db,
      req.params.id.match(/^[0-9a-f-]{36}$/)
        ? req.params.id
        : "00000000-0000-0000-0000-000000000000",
      a.userId,
    );
    if (done.length === 0) throw new AppError("NOT_FOUND", "That session doesn't exist.");
    if (req.params.id === a.sessionId) clearSessionCookie(reply, env);
    return reply.code(204).send();
  });

  app.post("/v1/auth/sessions/revoke-others", needAuth, async (req, reply) => {
    const a = req.auth as NonNullable<typeof req.auth>;
    await revokeAllSessions(db, a.userId, a.sessionId);
    return reply.code(204).send();
  });

  // ── Account deletion (soft, with a grace period) ───────────────────────
  app.delete(
    "/v1/me",
    { preHandler: authGuard({ allowPendingDeletion: true }), ...limit(env, 5, HOUR, true) },
    async (req, reply) => {
      const a = req.auth as NonNullable<typeof req.auth>;
      await auth.requestDeletion(a.userId, validate(passwordConfirmSchema, req.body).password);
      clearSessionCookie(reply, env);
      return reply.code(204).send();
    },
  );

  app.post(
    "/v1/me/cancel-deletion",
    { preHandler: authGuard({ allowPendingDeletion: true }) },
    async (req, reply) => {
      const a = req.auth as NonNullable<typeof req.auth>;
      await auth.cancelDeletion(a.userId);
      return reply.code(204).send();
    },
  );
}
