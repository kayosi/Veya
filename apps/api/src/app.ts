import { randomUUID } from "node:crypto";
import cookie from "@fastify/cookie";
import cors from "@fastify/cors";
import helmet from "@fastify/helmet";
import multipart from "@fastify/multipart";
import rateLimit from "@fastify/rate-limit";
import Fastify, { type FastifyBaseLogger, type FastifyError, type FastifyInstance } from "fastify";
import type { Env } from "./config/env";
import type { Database } from "./db/client";
import type { AppContext } from "./lib/context";
import { createEmailSender, type EmailSender } from "./lib/email";
import { AppError, toErrorBody } from "./lib/errors";
import { createStorage, type ObjectStorage } from "./lib/storage";
import { authRoutes } from "./modules/auth/routes";
import { cookieName, resolveSession } from "./modules/auth/session";
import { communityRoutes } from "./modules/community/routes";
import { type AnalyticsService, createAnalyticsService } from "./modules/discover/analytics";
import { discoverRoutes } from "./modules/discover/routes";
import { createDiscoverService, type DiscoverService } from "./modules/discover/service";
import { expressRoutes } from "./modules/express/routes";
import { type ExpressService, expressFor } from "./modules/express/service";
import { healthRoutes } from "./modules/health/routes";
import { meRoutes } from "./modules/me/routes";
import { meetRoutes } from "./modules/meet/routes";
import { notifierFor } from "./modules/notifications/notifier";
import { type PushService, pushFor } from "./modules/notifications/push";
import { sendReminders } from "./modules/notifications/reminders";
import { notificationRoutes } from "./modules/notifications/routes";
import { safetyRoutes } from "./modules/safety/routes";
import { Hub } from "./modules/talk/hub";
import { talkRoutes } from "./modules/talk/routes";
import { userRoutes } from "./modules/users/routes";
import { voiceStudioRoutes } from "./modules/voice-studio/routes";

export interface AppDeps {
  env: Env;
  logger: FastifyBaseLogger;
  db: Database;
  /** Overridable for tests. */
  mailer?: EmailSender;
  storage?: ObjectStorage;
  hub?: Hub;
}

/** Builds the Fastify app. No listening here, so tests can use `app.inject()`. */
export async function buildApp({
  env,
  logger,
  db,
  mailer,
  storage,
  hub,
}: AppDeps): Promise<FastifyInstance> {
  const app = Fastify({
    loggerInstance: logger,
    trustProxy: env.TRUST_PROXY,
    genReqId: (req) => {
      // Accept an upstream id only if it is short and printable; otherwise mint our own.
      const incoming = req.headers["x-request-id"];
      return typeof incoming === "string" && /^[\w.-]{1,64}$/.test(incoming)
        ? incoming
        : randomUUID();
    },
    bodyLimit: 1_048_576, // 1 MiB for JSON. Media uploads will use direct-to-storage URLs, not this API.
  });

  await app.register(helmet);
  await app.register(cors, {
    origin: env.WEB_ORIGIN,
    credentials: true,
    methods: ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  });
  await app.register(cookie);
  await app.register(multipart, {
    limits: { fileSize: 5 * 1024 * 1024, files: 1, fields: 3, parts: 4 },
  });
  await app.register(rateLimit, {
    max: env.RATE_LIMIT_PER_MINUTE,
    timeWindow: "1 minute",
    allowList: (req) => req.url === "/health", // keep liveness probes unthrottled
  });

  // ── Authentication context + CSRF defence ───────────────────────────────
  // Browsers always send an Origin header on cross-site and on same-site unsafe requests. When a
  // session cookie rides along, the Origin must be one of ours (SameSite=Lax is the second layer).
  app.decorateRequest("auth", null);
  const UNSAFE = new Set(["POST", "PUT", "PATCH", "DELETE"]);
  app.addHook("onRequest", async (req) => {
    const token = req.cookies[cookieName(env)];
    if (UNSAFE.has(req.method)) {
      const origin = req.headers.origin;
      const ok = origin ? env.WEB_ORIGIN.includes(origin) : !token;
      if (!ok) throw new AppError("FORBIDDEN", "This request came from an origin we don't trust.");
    }
    req.auth = token ? await resolveSession(db, env, token) : null;
  });

  app.addHook("onSend", async (req, reply) => {
    reply.header("x-request-id", req.id);
  });

  // The rate limiter does not cover unknown routes by default, so attach it explicitly.
  app.setNotFoundHandler({ preHandler: app.rateLimit() }, (req, reply) => {
    const err = new AppError("NOT_FOUND", "That resource does not exist.");
    reply.code(err.statusCode).send(toErrorBody(err, req.id));
  });

  app.setErrorHandler((error: FastifyError | AppError, req, reply) => {
    if (error instanceof AppError) {
      req.log.info({ code: error.code }, "request failed");
      return reply.code(error.statusCode).send(toErrorBody(error, req.id));
    }

    // Errors raised by Fastify itself and plugins carry a safe 4xx statusCode.
    const status = "statusCode" in error ? error.statusCode : undefined;
    if (status && status >= 400 && status < 500) {
      const mapped =
        status === 429
          ? new AppError("RATE_LIMITED", "Too many requests. Please slow down.")
          : status === 413
            ? new AppError("PAYLOAD_TOO_LARGE", "The request body is too large.")
            : new AppError("VALIDATION_ERROR", "The request is invalid.");
      return reply.code(mapped.statusCode).send(toErrorBody(mapped, req.id));
    }

    // Unexpected: log everything, tell the client nothing internal.
    req.log.error({ err: error }, "unhandled error");
    const internal = new AppError("INTERNAL_ERROR", "Something went wrong on our side.");
    return reply.code(internal.statusCode).send(toErrorBody(internal, req.id));
  });

  await app.register(healthRoutes, { db });

  const ctx: AppContext = {
    env,
    db,
    log: logger,
    mailer: mailer ?? createEmailSender(env, logger),
    storage: storage ?? (await createStorage(env)),
    hub: hub ?? new Hub(),
    afterBlock: [],
  };
  // Exposed so tests and shutdown code can wait for background video jobs.
  app.decorate("express", expressFor(ctx));
  app.decorate("analytics", createAnalyticsService(ctx.db));
  app.decorate("notifications", {
    push: pushFor(ctx),
    notifier: notifierFor(ctx),
    sendReminders: () => sendReminders(ctx),
  });
  app.decorate("discover", createDiscoverService(ctx, expressFor(ctx)));
  await app.register(authRoutes, ctx);
  await app.register(meRoutes, ctx);
  await app.register(userRoutes, ctx);
  await app.register(meetRoutes, ctx);
  await app.register(talkRoutes, ctx);
  await app.register(expressRoutes, ctx);
  await app.register(discoverRoutes, ctx);
  await app.register(communityRoutes, ctx);
  await app.register(notificationRoutes, ctx);
  await app.register(safetyRoutes, ctx);
  await app.register(voiceStudioRoutes, ctx);

  return app;
}

declare module "fastify" {
  interface FastifyInstance {
    express: ExpressService;
    analytics: AnalyticsService;
    discover: DiscoverService;
    notifications: {
      push: PushService;
      notifier: ReturnType<typeof notifierFor>;
      sendReminders: () => Promise<number>;
    };
  }
}
