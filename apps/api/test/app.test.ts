import { apiErrorSchema, livenessSchema } from "@veya/shared";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { buildApp } from "../src/app";
import { loadEnv } from "../src/config/env";
import { createDatabase } from "../src/db/client";
import { AppError, validate } from "../src/lib/errors";
import { createLogger } from "../src/lib/logger";

// These tests need NO database: the pool connects lazily and /health never touches it.
describe("app (no database required)", () => {
  let app: FastifyInstance;
  let close: () => Promise<void>;

  beforeAll(async () => {
    const env = loadEnv({
      NODE_ENV: "test",
      DATABASE_URL: "postgres://nobody:nothing@127.0.0.1:1/none",
      RATE_LIMIT_PER_MINUTE: "5",
    });
    const { db, pool } = createDatabase(env.DATABASE_URL);
    app = await buildApp({ env, logger: createLogger(env), db });
    // Test-only routes exercising the error pipeline.
    app.get("/__boom", async () => {
      throw new Error("secret database password is hunter2");
    });
    app.get("/__app-error", async () => {
      throw new AppError("CONFLICT", "Handle already taken.");
    });
    app.post("/__validate", async (req) =>
      validate(z.object({ handle: z.string().min(3) }), req.body),
    );
    close = async () => {
      await app.close();
      await pool.end();
    };
    await app.ready();
  });
  afterAll(async () => close());

  it("GET /health returns liveness", async () => {
    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(200);
    expect(livenessSchema.safeParse(res.json()).success).toBe(true);
  });

  it("sets security headers and a request id", async () => {
    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["x-request-id"]).toBeTruthy();
  });

  it("echoes a safe upstream request id and replaces an unsafe one", async () => {
    const good = await app.inject({ url: "/health", headers: { "x-request-id": "abc-123" } });
    expect(good.headers["x-request-id"]).toBe("abc-123");
    const bad = await app.inject({ url: "/health", headers: { "x-request-id": "a b<script>" } });
    expect(bad.headers["x-request-id"]).not.toBe("a b<script>");
  });

  it("returns the documented 404 body", async () => {
    const res = await app.inject({ method: "GET", url: "/nope" });
    expect(res.statusCode).toBe(404);
    const body = apiErrorSchema.parse(res.json());
    expect(body.error.code).toBe("NOT_FOUND");
    expect(body.error.requestId).toBe(res.headers["x-request-id"]);
  });

  it("maps AppError to its status and code", async () => {
    const res = await app.inject({ method: "GET", url: "/__app-error" });
    expect(res.statusCode).toBe(409);
    expect(apiErrorSchema.parse(res.json()).error.code).toBe("CONFLICT");
  });

  it("never leaks internal error details", async () => {
    const res = await app.inject({ method: "GET", url: "/__boom" });
    expect(res.statusCode).toBe(500);
    expect(res.body).not.toContain("hunter2");
    expect(apiErrorSchema.parse(res.json()).error.code).toBe("INTERNAL_ERROR");
  });

  it("returns field issues for invalid input", async () => {
    const res = await app.inject({ method: "POST", url: "/__validate", payload: { handle: "x" } });
    expect(res.statusCode).toBe(400);
    const body = apiErrorSchema.parse(res.json());
    expect(body.error.code).toBe("VALIDATION_ERROR");
    expect(body.error.issues?.[0]?.path).toBe("handle");
  });

  it("treats malformed JSON as a client error, not a 500", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/__validate",
      headers: { "content-type": "application/json" },
      payload: "{not json",
    });
    expect(res.statusCode).toBe(400);
    expect(apiErrorSchema.parse(res.json()).error.code).toBe("VALIDATION_ERROR");
  });

  it("rate limits with the documented error body", async () => {
    let last = 0;
    let body: unknown;
    for (let i = 0; i < 10; i++) {
      const res = await app.inject({ method: "GET", url: "/nope" });
      last = res.statusCode;
      body = res.json();
      if (last === 429) break;
    }
    expect(last).toBe(429);
    expect(apiErrorSchema.parse(body).error.code).toBe("RATE_LIMITED");
  });

  it("does not rate limit liveness probes", async () => {
    for (let i = 0; i < 20; i++) {
      const res = await app.inject({ method: "GET", url: "/health" });
      expect(res.statusCode).toBe(200);
    }
  });

  it("reports degraded readiness when the database is unreachable", async () => {
    // Fresh app so the rate limiter used above does not interfere.
    const env = loadEnv({
      NODE_ENV: "test",
      DATABASE_URL: "postgres://nobody:nothing@127.0.0.1:1/none",
    });
    const { db, pool } = createDatabase(env.DATABASE_URL);
    const fresh = await buildApp({ env, logger: createLogger(env), db });
    const res = await fresh.inject({ method: "GET", url: "/ready" });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ status: "degraded", checks: { database: "down" } });
    await fresh.close();
    await pool.end();
  });
});
