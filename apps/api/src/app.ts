import { randomUUID } from "node:crypto";
import cors from "@fastify/cors";
import helmet from "@fastify/helmet";
import rateLimit from "@fastify/rate-limit";
import Fastify, { type FastifyBaseLogger, type FastifyError, type FastifyInstance } from "fastify";
import type { Env } from "./config/env";
import type { Database } from "./db/client";
import { AppError, toErrorBody } from "./lib/errors";
import { healthRoutes } from "./modules/health/routes";

export interface AppDeps {
  env: Env;
  logger: FastifyBaseLogger;
  db: Database;
}

/** Builds the Fastify app. No listening here, so tests can use `app.inject()`. */
export async function buildApp({ env, logger, db }: AppDeps): Promise<FastifyInstance> {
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
  await app.register(rateLimit, {
    max: env.RATE_LIMIT_PER_MINUTE,
    timeWindow: "1 minute",
    allowList: (req) => req.url === "/health", // keep liveness probes unthrottled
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

  return app;
}
