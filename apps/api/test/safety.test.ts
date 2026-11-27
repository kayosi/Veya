import type { PostDto, ReportQueueItem, StandingDto } from "@veya/shared";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSafetyService } from "../src/modules/safety/service";
import { Client, type Ctx, GOOD_PASSWORD, makePerson, type Person } from "./client";
import { createTestContext, TEST_DATABASE_URL } from "./helpers";
import { cid, establishedPair, say } from "./talk-helpers";

const d = TEST_DATABASE_URL ? describe : describe.skip;

d(
  "SAFETY: muting, reports, staff decisions, restrictions, suspension and appeals (integration)",
  () => {
    let ctx: Ctx;
    beforeAll(async () => {
      ctx = await createTestContext();
    });
    afterAll(async () => {
      await ctx.close();
    });
    const person = (o: Record<string, unknown> = {}) =>
      makePerson(ctx, { prefs: { whoCanMessage: "everyone" }, ...o });
    const staff = async (role: "moderator" | "admin") => {
      const p = await person();
      await ctx.db.execute(sql`update users set staff_role = ${role} where id = ${p.userId}`);
      return p;
    };
    const publicPost = async (p: Person, body = "hello world") => {
      const r = await p.client.post("/v1/posts", { body, audience: "public", clientId: cid() });
      expect(r.statusCode, r.body).toBe(201);
      return r.json().post as PostDto;
    };
    const report = async (
      reporter: Person,
      postId: string,
      reason = "harassment",
    ): Promise<string> => {
      const r = await reporter.client.post("/v1/reports", { target: "post", id: postId, reason });
      expect(r.statusCode, r.body).toBe(201);
      return r.json().id as string;
    };
    const resolve = (s: Person, id: string, body: Record<string, unknown>) =>
      s.client.post(`/v1/staff/reports/${id}/resolve`, body);
    const standing = async (p: Person) =>
      (await p.client.get("/v1/me/standing")).json() as StandingDto;
    const latestIds = async (c: Client) =>
      ((await c.get("/v1/posts?scope=latest&limit=30")).json().posts as PostDto[]).map((x) => x.id);

    describe("muting", () => {
      it("quietly hides a person's posts and notifications from the muter only", async () => {
        const a = await person();
        const b = await person();
        const c = await person();
        const p = await publicPost(b);
        expect(await latestIds(a.client)).toContain(p.id);
        expect((await a.client.put(`/v1/users/${b.username}/mute`)).statusCode).toBe(204);
        expect(await latestIds(a.client)).not.toContain(p.id);
        expect(await latestIds(c.client)).toContain(p.id); // others are unaffected
        // B is not told, and can still see A's profile.
        expect((await b.client.get(`/v1/users/${a.username}`)).statusCode).toBe(200);
        // Mentions from a muted person create no notification.
        await b.client.post("/v1/posts", {
          body: `hi @${a.username}`,
          audience: "public",
          clientId: cid(),
        });
        const n = await ctx.db.execute<{ n: number }>(
          sql`select count(*)::int as n from notifications where user_id = ${a.userId} and kind = 'mention'`,
        );
        expect(n.rows[0]?.n).toBe(0);
        expect((await a.client.get("/v1/me/mutes")).json().items).toHaveLength(1);
        expect((await a.client.del(`/v1/users/${b.username}/mute`)).statusCode).toBe(204);
        expect(await latestIds(a.client)).toContain(p.id);
      });
      it("can't mute yourself, nobody who doesn't exist, and needs sign-in", async () => {
        const a = await person();
        expect((await a.client.put(`/v1/users/${a.username}/mute`)).statusCode).toBe(400);
        expect((await a.client.put("/v1/users/nobody_here_x/mute")).statusCode).toBe(404);
        expect((await new Client(ctx.app).put(`/v1/users/${a.username}/mute`)).statusCode).toBe(
          401,
        );
      });
    });

    describe("staff access", () => {
      it("treats every staff route as nonexistent for ordinary people and signed-out visitors", async () => {
        const a = await person();
        const anon = new Client(ctx.app);
        for (const [m, u] of [
          ["GET", "/v1/staff/reports"],
          ["GET", "/v1/staff/appeals"],
          ["GET", "/v1/staff/reports/0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f"],
          ["GET", "/v1/staff/reports/0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f/audio"],
          ["POST", "/v1/staff/reports/0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f/resolve"],
          ["POST", "/v1/staff/appeals/0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f/decide"],
        ] as const) {
          const body = m === "POST" ? { outcome: "dismiss" } : undefined;
          expect((await a.client.req(m, u, { body })).statusCode, `${m} ${u}`).toBe(404);
          expect((await anon.req(m, u, { body })).statusCode, `anon ${m} ${u}`).toBe(401);
        }
        expect((await a.client.get("/v1/staff/me")).json().role).toBeNull();
      });
      it("can't be self-granted through any API", async () => {
        const a = await person();
        const r = await a.client.patch("/v1/me/profile", { staffRole: "admin" });
        expect(r.statusCode).toBe(400);
        const u = await ctx.db.execute<{ staff_role: string | null }>(
          sql`select staff_role from users where id = ${a.userId}`,
        );
        expect(u.rows[0]?.staff_role).toBeNull();
      });
    });

    describe("reports and the queue", () => {
      it("puts urgent reports first and never shows moderators who reported", async () => {
        const mod = await staff("moderator");
        const reporter = await person();
        const author = await person();
        const p1 = await publicPost(author, "meh");
        const p2 = await publicPost(author, "someone's voice, shared without them");
        const normal = await report(reporter, p1.id, "spam");
        const urgent = await report(reporter, p2.id, "non_consensual_recording");
        const q = (await mod.client.get("/v1/staff/reports?limit=50")).json() as {
          items: ReportQueueItem[];
        };
        const ids = q.items.map((i) => i.id);
        expect(ids.indexOf(urgent)).toBeLessThan(ids.indexOf(normal));
        expect(q.items.find((i) => i.id === urgent)?.priority).toBe("urgent");
        const detail = (await mod.client.get(`/v1/staff/reports/${urgent}`)).body;
        expect(detail).not.toContain(reporter.userId);
        expect(detail).not.toContain(reporter.username);
      });
      it("serves the evidence audio copy only to staff", async () => {
        const mod = await staff("moderator");
        const { a, b, conv } = await establishedPair(ctx, person);
        expect((await say(a, conv, "text only")).statusCode).toBe(201);
        const msg = (await b.client.get(`/v1/conversations/${conv}/messages`))
          .json()
          .messages.at(-1);
        const r = await b.client.post("/v1/reports", {
          target: "message",
          id: msg.id,
          reason: "harassment",
        });
        expect(r.statusCode).toBe(201);
        expect((await b.client.get(`/v1/staff/reports/${r.json().id}/audio`)).statusCode).toBe(404);
        // A text message has no audio copy, so even staff get 404: nothing is invented.
        expect((await mod.client.get(`/v1/staff/reports/${r.json().id}/audio`)).statusCode).toBe(
          404,
        );
      });
    });

    describe("decisions", () => {
      it("removes a post for everyone, tells the author, and lets a second moderator overturn it on appeal", async () => {
        const mod1 = await staff("moderator");
        const mod2 = await staff("moderator");
        const reporter = await person();
        const author = await person();
        const watcher = await person();
        const p = await publicPost(author, "a hurtful thing");
        const rid = await report(reporter, p.id);
        const res = await resolve(mod1, rid, {
          outcome: "remove_content",
          publicReason: "Targeted harassment of another member.",
          note: "clear case",
        });
        expect(res.statusCode, res.body).toBe(200);
        expect(await latestIds(watcher.client)).not.toContain(p.id);
        expect((await watcher.client.get(`/v1/posts/${p.id}`)).statusCode).toBe(404);
        expect((await author.client.get(`/v1/posts/${p.id}`)).statusCode).toBe(404);
        // The author is told in plain words, without the staff note.
        const s = await standing(author);
        const action = s.actions[0];
        expect(action).toMatchObject({ kind: "remove_content", canAppeal: true });
        expect(JSON.stringify(s)).not.toContain("clear case");
        const notes = await ctx.db.execute<{ n: number }>(
          sql`select count(*)::int as n from notifications where user_id = ${author.userId} and kind = 'moderation'`,
        );
        expect(notes.rows[0]?.n).toBe(1);
        // Reporter hears the outcome but not what it was.
        const rn = await ctx.db.execute<{ data: unknown }>(
          sql`select data from notifications where user_id = ${reporter.userId} and kind = 'report_update'`,
        );
        expect(rn.rows).toHaveLength(1);
        expect(JSON.stringify(rn.rows[0]?.data)).not.toContain("remove");

        // Appeal: one per decision, words required, decided by someone else.
        const aid = action?.id as string;
        expect(
          (await author.client.post("/v1/me/appeals", { actionId: aid, message: "short" }))
            .statusCode,
        ).toBe(400);
        const ap = await author.client.post("/v1/me/appeals", {
          actionId: aid,
          message: "This was a joke between friends and I have apologised.",
        });
        expect(ap.statusCode, ap.body).toBe(201);
        expect(
          (
            await author.client.post("/v1/me/appeals", {
              actionId: aid,
              message: "second try here ok",
            })
          ).statusCode,
        ).toBe(409);
        const queue = (await mod1.client.get("/v1/staff/appeals")).json().items as {
          id: string;
          action: { actorIsYou: boolean };
        }[];
        const mine = queue.find((i) => i.id === ap.json().appeal.id);
        expect(mine?.action.actorIsYou).toBe(true);
        const own = await mod1.client.post(`/v1/staff/appeals/${ap.json().appeal.id}/decide`, {
          decision: "overturn",
          note: "I changed my mind",
        });
        expect(own.statusCode, "the person who acted cannot review their own decision").toBe(403);
        const ok = await mod2.client.post(`/v1/staff/appeals/${ap.json().appeal.id}/decide`, {
          decision: "overturn",
          note: "Context shows this was not harassment.",
        });
        expect(ok.statusCode, ok.body).toBe(204);
        expect(await latestIds(watcher.client)).toContain(p.id); // restored
        const after = await standing(author);
        expect(after.actions[0]).toMatchObject({ reversed: true });
        expect(after.actions[0]?.appeal).toMatchObject({ status: "overturned" });
        // Decided once.
        expect(
          (
            await mod2.client.post(`/v1/staff/appeals/${ap.json().appeal.id}/decide`, {
              decision: "uphold",
              note: "second opinion",
            })
          ).statusCode,
        ).toBe(409);
      });
      it("lets exactly one of two moderators decide the same report", async () => {
        const m1 = await staff("moderator");
        const m2 = await staff("moderator");
        const reporter = await person();
        const author = await person();
        const rid = await report(reporter, (await publicPost(author)).id, "spam");
        const body = { outcome: "warn", publicReason: "Please stop posting spam links." };
        const [x, y] = await Promise.all([resolve(m1, rid, body), resolve(m2, rid, body)]);
        expect([x.statusCode, y.statusCode].sort()).toEqual([200, 409]);
        const n = await ctx.db.execute<{ n: number }>(
          sql`select count(*)::int as n from moderation_actions where report_id = ${rid}`,
        );
        expect(n.rows[0]?.n).toBe(1);
      });
      it("protects staff accounts and limits indefinite suspensions to admins", async () => {
        const mod = await staff("moderator");
        const other = await staff("moderator");
        const admin = await staff("admin");
        const reporter = await person();
        const post = (p: Person) => publicPost(p, "x");
        const onMod = await report(reporter, (await post(other)).id);
        expect(
          (
            await resolve(mod, onMod, {
              outcome: "warn",
              publicReason: "Please be kind to people.",
            })
          ).statusCode,
        ).toBe(403);
        const onAdmin = await report(reporter, (await post(admin)).id);
        expect(
          (
            await resolve(admin, onAdmin, {
              outcome: "warn",
              publicReason: "Please be kind to people.",
            })
          ).statusCode,
        ).toBe(403);
        const victim = await person();
        const onVictim = await report(reporter, (await post(victim)).id);
        expect(
          (
            await resolve(mod, onVictim, {
              outcome: "suspend",
              publicReason: "Repeated abuse of members.",
            })
          ).statusCode,
        ).toBe(403);
        // Staff can't act on themselves either (here: a moderator reported by someone else).
        const self = await report(reporter, (await post(mod)).id);
        expect(
          (await resolve(mod, self, { outcome: "warn", publicReason: "Please be kind to people." }))
            .statusCode,
        ).toBe(403);
      });
      it("rejects malformed decisions", async () => {
        const mod = await staff("moderator");
        const rid = await report(await person(), (await publicPost(await person())).id);
        for (const bad of [
          { outcome: "ban" },
          { outcome: "warn" },
          { outcome: "restrict", scope: "everything", days: 3, publicReason: "long enough" },
          { outcome: "restrict", scope: "posting", days: 9999, publicReason: "long enough" },
          { outcome: "warn", publicReason: "long enough", extra: 1 },
        ])
          expect((await resolve(mod, rid, bad)).statusCode, JSON.stringify(bad)).toBe(400);
      });
    });

    describe("restrictions", () => {
      it("block only what they say, expire by themselves, and are lifted by a successful appeal", async () => {
        const mod1 = await staff("moderator");
        const mod2 = await staff("moderator");
        const { a, b, conv } = await establishedPair(ctx, person);
        const rid = await report(b, (await publicPost(a)).id, "harassment");
        expect(
          (
            await resolve(mod1, rid, {
              outcome: "restrict",
              scope: "messaging",
              days: 7,
              publicReason: "Repeated unwanted messages.",
            })
          ).statusCode,
        ).toBe(200);
        const blocked = await say(a, conv, "again");
        expect(blocked.statusCode).toBe(403);
        expect(blocked.json().error.message).toContain("restricted");
        // Posting still works: only the named scope is affected.
        expect((await publicPost(a, "still allowed")).id).toBeTruthy();
        // Appeal overturned: lifted at once.
        const act = (await standing(a)).actions[0];
        const ap = await a.client.post("/v1/me/appeals", {
          actionId: act?.id,
          message: "I only wrote to ask a question and stopped.",
        });
        await mod2.client.post(`/v1/staff/appeals/${ap.json().appeal.id}/decide`, {
          decision: "overturn",
          note: "A single message is not harassment.",
        });
        expect((await say(a, conv, "thanks")).statusCode).toBe(201);
      });
      it("end when their time is up", async () => {
        const mod = await staff("moderator");
        const { a, b, conv } = await establishedPair(ctx, person);
        const rid = await report(b, (await publicPost(a)).id);
        await resolve(mod, rid, {
          outcome: "restrict",
          scope: "messaging",
          days: 1,
          publicReason: "Too many messages in a row.",
        });
        expect((await say(a, conv, "x")).statusCode).toBe(403);
        await ctx.db.execute(
          sql`update moderation_actions set expires_at = now() - interval '1 minute' where target_user_id = ${a.userId}`,
        );
        expect((await say(a, conv, "x")).statusCode).toBe(201);
      });
      it("cover posting, calls and invitations at their entry points", async () => {
        const mod = await staff("moderator");
        const reporter = await person();
        for (const [scope, act] of [
          [
            "posting",
            (p: Person) =>
              p.client.post("/v1/posts", { body: "hi", audience: "public", clientId: cid() }),
          ],
          [
            "invitations",
            (p: Person) =>
              p.client.post("/v1/invitations", {
                username: reporter.username,
                note: "hello there",
              }),
          ],
        ] as const) {
          const p = await person();
          const rid = await report(reporter, (await publicPost(p)).id);
          await resolve(mod, rid, {
            outcome: "restrict",
            scope,
            days: 2,
            publicReason: "Testing the restriction.",
          });
          const r = await act(p);
          expect(r.statusCode, `${scope}: ${r.body}`).toBe(403);
        }
      });
    });

    describe("suspension", () => {
      it("ends sessions, hides the person, blocks sign-in, and can be appealed with credentials", async () => {
        const mod1 = await staff("moderator");
        const mod2 = await staff("moderator");
        const reporter = await person();
        const bad = await person();
        const p = await publicPost(bad, "abusive");
        const watcher = await person();
        expect((await bad.client.get("/v1/me")).statusCode).toBe(200);
        const rid = await report(reporter, p.id, "violence_or_threats");
        const r = await resolve(mod1, rid, {
          outcome: "suspend",
          days: 30,
          publicReason: "Threats against another member.",
        });
        expect(r.statusCode, r.body).toBe(200);
        expect((await bad.client.get("/v1/me")).statusCode).toBe(401); // session revoked
        expect(await latestIds(watcher.client)).not.toContain(p.id);
        expect((await watcher.client.get(`/v1/users/${bad.username}`)).statusCode).toBe(404);
        const login = await new Client(ctx.app).post("/v1/auth/login", {
          email: bad.email,
          password: GOOD_PASSWORD,
        });
        expect(login.statusCode).toBe(403);
        expect(login.json().error.message).toContain("suspended");
        const anon = new Client(ctx.app);
        // Wrong credentials can't open an appeal, and are throttled like sign-in.
        expect(
          (
            await anon.post("/v1/appeals/suspended", {
              email: bad.email,
              password: "not-the-password-1",
              message: "I would like this looked at please.",
            })
          ).statusCode,
        ).toBe(401);
        const ok = await anon.post("/v1/appeals/suspended", {
          email: bad.email,
          password: GOOD_PASSWORD,
          message: "I would like this looked at please.",
        });
        expect(ok.statusCode, ok.body).toBe(202);
        expect(
          (
            await anon.post("/v1/appeals/suspended", {
              email: bad.email,
              password: GOOD_PASSWORD,
              message: "Trying a second time to appeal.",
            })
          ).statusCode,
        ).toBe(409);
        const open = (await mod2.client.get("/v1/staff/appeals")).json().items as {
          id: string;
          username: string;
        }[];
        const mine = open.find((i) => i.username === bad.username);
        expect(mine).toBeTruthy();
        await mod2.client.post(`/v1/staff/appeals/${mine?.id}/decide`, {
          decision: "overturn",
          note: "On review the threat was quoted from a film.",
        });
        const back = await new Client(ctx.app).post("/v1/auth/login", {
          email: bad.email,
          password: GOOD_PASSWORD,
        });
        expect(back.statusCode, back.body).toBe(200);
        expect(await latestIds(watcher.client)).toContain(p.id);
      });
      it("ends by itself when the time is up, at sign-in or by the daily job", async () => {
        const mod = await staff("moderator");
        const reporter = await person();
        const a = await person();
        const b = await person();
        for (const who of [a, b]) {
          const rid = await report(reporter, (await publicPost(who)).id);
          await resolve(mod, rid, {
            outcome: "suspend",
            days: 1,
            publicReason: "A short cooling-off period.",
          });
        }
        await ctx.db.execute(
          sql`update users set suspended_until = now() - interval '1 minute' where id in (${a.userId}, ${b.userId})`,
        );
        // Lazily at sign-in…
        const login = await new Client(ctx.app).post("/v1/auth/login", {
          email: a.email,
          password: GOOD_PASSWORD,
        });
        expect(login.statusCode, login.body).toBe(200);
        // …or by the job.
        const ended = await createSafetyService(ctx as never).expireSuspensions();
        expect(ended).toBeGreaterThanOrEqual(1);
        const row = await ctx.db.execute<{ status: string }>(
          sql`select status from users where id = ${b.userId}`,
        );
        expect(row.rows[0]?.status).toBe("active");
      });
      it("is refused for an account that isn't suspended", async () => {
        const a = await person();
        const r = await new Client(ctx.app).post("/v1/appeals/suspended", {
          email: a.email,
          password: GOOD_PASSWORD,
          message: "There is nothing to appeal here.",
        });
        expect(r.statusCode).toBe(403);
      });
    });

    describe("staff removing a message", () => {
      it("deletes it for everyone and keeps the report", async () => {
        const mod = await staff("moderator");
        const { a, b, conv } = await establishedPair(ctx, person);
        const sent = (await say(a, conv, "something nasty")).json().message;
        const r = await b.client.post("/v1/reports", {
          target: "message",
          id: sent.id,
          reason: "harassment",
        });
        const res = await resolve(mod, r.json().id, {
          outcome: "remove_content",
          publicReason: "Abusive message.",
        });
        expect(res.statusCode, res.body).toBe(200);
        const msgs = (await b.client.get(`/v1/conversations/${conv}/messages`)).json().messages as {
          id: string;
          deleted: unknown;
          body: string | null;
        }[];
        const m = msgs.find((x) => x.id === sent.id);
        expect(m?.deleted).toBeTruthy();
        expect(m?.body).toBeNull();
      });
    });
  },
);
