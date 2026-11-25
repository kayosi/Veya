import {
  analyticsBatchSchema,
  DAILY_TAG,
  dailyPrompt,
  discoverFeedQuerySchema,
  type PromptsDto,
  searchQuerySchema,
  WEEKLY_TAG,
  weeklyChallenge,
} from "@veya/shared";
import { sql } from "drizzle-orm";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { AppContext } from "../../lib/context";
import { AppError, validate } from "../../lib/errors";
import { HOUR, limit, MIN } from "../../lib/limits";
import { authGuard } from "../auth/session";

export async function discoverRoutes(app: FastifyInstance, ctx: AppContext) {
  const { env } = ctx;
  const discover = app.discover;
  const analytics = app.analytics;
  const viewer = (req: FastifyRequest) => (req.auth?.status === "active" ? req.auth.userId : null);
  const verified = { preHandler: authGuard({ requireVerifiedEmail: true }) };

  app.get("/v1/discover/feed", limit(env, 120, MIN), async (req, reply) => {
    const q = validate(discoverFeedQuerySchema, req.query ?? {});
    reply.header("cache-control", "private, no-store");
    return discover.feed(viewer(req), q);
  });
  app.get("/v1/discover/topics", limit(env, 120, MIN), async (_req, reply) => {
    reply.header("cache-control", "public, max-age=60");
    return discover.topics();
  });
  app.get("/v1/discover/creators", limit(env, 60, MIN), async (req, reply) => {
    reply.header("cache-control", "private, no-store");
    return discover.creators(viewer(req));
  });
  // Today's conversation prompt and this week's musical challenge. The same for everyone; answering is optional.
  app.get("/v1/prompts/today", limit(env, 120, MIN), async (_req, reply) => {
    reply.header("cache-control", "public, max-age=300");
    const now = new Date();
    const day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const week = weeklyChallenge(now);
    const count = async (tag: string, since: Date) =>
      (
        await ctx.db.execute<{ n: number }>(sql`
          select count(distinct x.id)::int as n from post_tags t join posts x on x.id = t.post_id
          where t.tag = ${tag} and x.audience = 'public' and x.status = 'published'
            and x.parent_id is null and x.published_at >= ${since.toISOString()}::timestamptz`)
      ).rows[0]?.n ?? 0;
    const out: PromptsDto = {
      daily: { ...dailyPrompt(now), tag: DAILY_TAG, answers: await count(DAILY_TAG, day) },
      weekly: {
        ...week,
        tag: WEEKLY_TAG,
        answers: await count(WEEKLY_TAG, new Date(week.startsAt)),
      },
    };
    return out;
  });
  app.get("/v1/search", limit(env, 60, MIN), async (req, reply) => {
    const q = validate(searchQuerySchema, req.query ?? {});
    reply.header("cache-control", "private, no-store");
    return discover.search(viewer(req), q);
  });

  // Usage events: counters only (see analytics.ts). Signed-in people; sendBeacon-friendly (JSON body).
  app.post("/v1/events", { ...verified, ...limit(env, 300, HOUR, true) }, async (req, reply) => {
    const b = validate(analyticsBatchSchema, req.body);
    const r = await analytics.record(viewer(req), b.events, {
      gpc: req.headers["sec-gpc"] as string | undefined,
      dnt: req.headers.dnt as string | undefined,
    });
    return reply.code(202).send(r);
  });
  app.get("/v1/me/insights", { ...verified, ...limit(env, 60, MIN, true) }, async (req) => {
    const q = validate(
      z.object({ days: z.coerce.number().int().min(1).max(90).default(28) }),
      req.query ?? {},
    );
    const me = viewer(req);
    if (!me) throw new AppError("UNAUTHENTICATED", "Please sign in.");
    return analytics.insights(me, q.days);
  });
}
