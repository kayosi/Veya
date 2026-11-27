import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client, type Ctx } from "./client";
import { createTestContext, TEST_DATABASE_URL } from "./helpers";

const d = TEST_DATABASE_URL ? describe : describe.skip;
const walk = (p: string): string[] =>
  readdirSync(p).flatMap((f) => {
    const q = join(p, f);
    return statSync(q).isDirectory() ? walk(q) : [q];
  });

/** Routes that are meant to answer a signed-out visitor. Everything else must say 401. */
const PUBLIC = new Set([
  "GET /health",
  "GET /ready",
  "GET /v1/communities",
  "GET /v1/communities/:slug",
  "GET /v1/discover/creators",
  "GET /v1/discover/feed",
  "GET /v1/discover/topics",
  "GET /v1/interests",
  "GET /v1/posts",
  "GET /v1/posts/:id",
  "GET /v1/posts/:id/audio",
  "GET /v1/posts/:id/image",
  "GET /v1/posts/:id/replies",
  "GET /v1/posts/:id/thumb",
  "GET /v1/posts/:id/video",
  "GET /v1/prompts/today",
  "GET /v1/push/config",
  "GET /v1/search",
  "GET /v1/usernames/:username/available",
  "GET /v1/users/:username",
  "GET /v1/users/:username/avatar",
  "GET /v1/users/:username/voice-intro",
  "POST /v1/appeals/suspended",
  "POST /v1/auth/forgot-password",
  "POST /v1/auth/login",
  "POST /v1/auth/logout",
  "POST /v1/auth/register",
  "POST /v1/auth/resend-verification",
  "POST /v1/auth/reset-password",
  "POST /v1/auth/verify-email",
]);

d("SECURITY: every route not on the public list rejects a signed-out caller (integration)", () => {
  let ctx: Ctx;
  beforeAll(async () => {
    ctx = await createTestContext();
  });
  afterAll(async () => {
    await ctx.close();
  });
  it("finds the routes in the source and calls each one without a session", async () => {
    const routes: { method: string; path: string }[] = [];
    for (const f of walk("src/modules").filter((x) => x.endsWith("routes.ts")))
      for (const m of readFileSync(f, "utf8").matchAll(
        /(?:app|r)\.(get|post|put|patch|delete)\(\s*\n?\s*"(\/[^"]*)"/g,
      ))
        routes.push({ method: (m[1] as string).toUpperCase(), path: m[2] as string });
    expect(routes.length).toBeGreaterThan(120); // the scan itself must not silently find nothing
    const open: string[] = [];
    for (const r of routes) {
      const url = r.path.replace(/:[A-Za-z]+/g, "0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f");
      const res = await new Client(ctx.app).req(r.method as "GET", url, { body: {} });
      if (res.statusCode !== 401 && !PUBLIC.has(`${r.method} ${r.path}`))
        open.push(`${res.statusCode} ${r.method} ${r.path}`);
      if (PUBLIC.has(`${r.method} ${r.path}`)) expect(res.statusCode).not.toBe(500);
    }
    expect(open, "routes that answered a signed-out caller but are not on the public list").toEqual(
      [],
    );
  });
});
