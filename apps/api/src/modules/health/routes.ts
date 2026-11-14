import type { Liveness, Readiness } from "@veya/shared";
import { sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { Database } from "../../db/client";

export const API_VERSION = "0.1.0";

export async function healthRoutes(app: FastifyInstance, opts: { db: Database }) {
  // Liveness: the process is up. Never touches dependencies.
  app.get(
    "/health",
    async (): Promise<Liveness> => ({
      status: "ok",
      service: "veya-api",
      version: API_VERSION,
      uptimeSeconds: Math.round(process.uptime()),
    }),
  );

  // Readiness: dependencies are reachable. Load balancers should use this.
  app.get("/ready", async (_req, reply): Promise<Readiness> => {
    try {
      await opts.db.execute(sql`select 1`);
      return { status: "ready", checks: { database: "up" } };
    } catch {
      reply.code(503);
      return { status: "degraded", checks: { database: "down" } };
    }
  });
}
