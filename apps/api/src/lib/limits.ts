import type { FastifyRequest } from "fastify";
import type { Env } from "../config/env";

/** Per-route rate limit. Auth limits are multiplied by AUTH_RATE_LIMIT_SCALE (1 in production). */
export function limit(env: Env, max: number, windowMs: number, perUser = false) {
  return {
    config: {
      rateLimit: {
        max: max * env.AUTH_RATE_LIMIT_SCALE,
        timeWindow: windowMs,
        // Authenticated actions are limited per account so a shared IP (mobile carrier NAT) is not punished.
        ...(perUser ? { keyGenerator: (req: FastifyRequest) => req.auth?.userId ?? req.ip } : {}),
      },
    },
  };
}
export const MIN = 60_000;
export const HOUR = 60 * MIN;
