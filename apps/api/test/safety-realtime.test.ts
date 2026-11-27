import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Ctx, makePerson, type Person } from "./client";
import { createTestContext, TEST_DATABASE_URL } from "./helpers";
import { cid, listen, WsClient } from "./talk-helpers";

const d = TEST_DATABASE_URL ? describe : describe.skip;

d("SAFETY: a suspension ends live connections too (integration, real WebSockets)", () => {
  let ctx: Ctx;
  let base: string;
  const sockets: WsClient[] = [];
  beforeAll(async () => {
    ctx = await createTestContext();
    base = await listen(ctx);
  });
  afterAll(async () => {
    for (const s of sockets) s.terminate();
    await ctx.close();
  });
  const mk = (o: Record<string, unknown> = {}) =>
    makePerson(ctx, { prefs: { whoCanMessage: "everyone" }, ...o });

  it("closes an open socket and refuses a new one", async () => {
    const mod = await mk();
    await ctx.db.execute(sql`update users set staff_role = 'moderator' where id = ${mod.userId}`);
    const reporter: Person = await mk();
    const bad: Person = await mk();
    const post = await bad.client.post("/v1/posts", {
      body: "x",
      audience: "public",
      clientId: cid(),
    });
    const rid = (
      await reporter.client.post("/v1/reports", {
        target: "post",
        id: post.json().post.id,
        reason: "harassment",
      })
    ).json().id;
    const ws = await WsClient.connect(base, bad);
    sockets.push(ws);
    const res = await mod.client.post(`/v1/staff/reports/${rid}/resolve`, {
      outcome: "suspend",
      days: 3,
      publicReason: "Harassment of other members.",
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(await ws.waitClosed()).toBe(4003);
    await expect(WsClient.connect(base, bad)).rejects.toThrow(/401/);
  });
});
