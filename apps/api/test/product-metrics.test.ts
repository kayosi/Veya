import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { productMetrics } from "../src/modules/discover/product-metrics";
import { type Ctx, makePerson } from "./client";
import { createTestContext, TEST_DATABASE_URL } from "./helpers";

const d = TEST_DATABASE_URL ? describe : describe.skip;

d("analytics: product and safety metrics are aggregate counts (integration)", () => {
  let ctx: Ctx;
  beforeAll(async () => {
    ctx = await createTestContext();
  });
  afterAll(async () => {
    await ctx.close();
  });

  it("counts activity, invitations and reports, and exposes no identities", async () => {
    const before = await productMetrics(ctx.db, 7);
    const a = await makePerson(ctx, { prefs: { whoCanMessage: "everyone" } });
    const b = await makePerson(ctx, { prefs: { whoCanMessage: "everyone" } });
    await ctx.db.execute(
      sql`insert into activity_days (user_id, day) values (${a.userId}, (now() at time zone 'utc')::date - 1), (${b.userId}, (now() at time zone 'utc')::date - 1)`,
    );
    await a.client.post("/v1/reports", { target: "user", id: b.username, reason: "self_harm" });
    const after = await productMetrics(ctx.db, 7);
    expect(after.activity.dau_yesterday).toBe(before.activity.dau_yesterday + 2);
    expect(after.activity.wau).toBeGreaterThanOrEqual(after.activity.dau_yesterday);
    expect(after.safety.reports).toBe(before.safety.reports + 1);
    expect(after.safety.reports_urgent).toBe(before.safety.reports_urgent + 1);
    const text = JSON.stringify(after);
    expect(text).not.toContain(a.username);
    expect(text).not.toContain(a.userId);
  });

  it("returns null ratios instead of dividing by zero", async () => {
    const m = await productMetrics(ctx.db, 1);
    for (const v of [
      m.invitations.acceptanceRate,
      m.voicePosts.processingSuccessRate,
      m.messages.musicalShareOfVoice,
    ])
      expect(v === null || (v >= 0 && v <= 1)).toBe(true);
  });
});
