import { createVerify } from "node:crypto";
import {
  type CommunityDto,
  dailyPrompt,
  extractMentions,
  type NotificationsPage,
  type PostDto,
  type PromptsDto,
  weeklyChallenge,
} from "@veya/shared";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  allowedEndpoint,
  generateVapidKeys,
  vapidAuthorization,
} from "../src/modules/notifications/push";
import { retentionMetrics } from "../src/modules/notifications/retention";
import { Client, type Ctx, makePerson, type Person, uniq } from "./client";
import { createTestContext, TEST_DATABASE_URL } from "./helpers";
import { wav } from "./media-fixtures";
import { cid, establishedPair, openDirect, say } from "./talk-helpers";

const d = TEST_DATABASE_URL ? describe : describe.skip;

d(
  "NOTIFICATIONS: creation, collapsing, authorization, preferences, push, reminders (integration)",
  () => {
    let ctx: Ctx;
    const anon = () => new Client(ctx.app);
    beforeAll(async () => {
      ctx = await createTestContext();
    });
    afterAll(async () => {
      await ctx.close();
    });

    const inbox = async (p: Person, q = "") => {
      const r = await p.client.get(`/v1/notifications${q}`);
      expect(r.statusCode, r.body).toBe(200);
      return r.json() as NotificationsPage;
    };
    const kinds = async (p: Person) => (await inbox(p)).items.map((n) => n.kind);
    const text = async (p: Person, body: string, extra: Record<string, unknown> = {}) => {
      const r = await p.client.post("/v1/posts", {
        body,
        audience: "public",
        clientId: cid(),
        ...extra,
      });
      expect(r.statusCode, r.body).toBe(201);
      return r.json().post as PostDto;
    };
    const react = (p: Person, id: string, kind = "like") =>
      p.client.put(`/v1/posts/${id}/reaction`, { kind });
    const reply = (p: Person, id: string, body: string) =>
      p.client.post(`/v1/posts/${id}/replies`, { body, clientId: cid() });

    describe("what creates a notification", () => {
      it("tells people about follows, collapsing repeats from the same person", async () => {
        const a = await makePerson(ctx);
        const b = await makePerson(ctx);
        expect((await b.client.post(`/v1/users/${a.username}/follow`)).statusCode).toBe(200);
        const n = await inbox(a);
        expect(n.items).toHaveLength(1);
        expect(n.items[0]).toMatchObject({
          kind: "follow",
          read: false,
          actor: { username: b.username },
        });
        expect(n.unread).toBe(1);
        // The actor card carries no account id or email.
        expect(Object.keys(n.items[0]?.actor ?? {}).sort()).toEqual([
          "avatarUrl",
          "displayName",
          "username",
        ]);
        await b.client.del(`/v1/users/${a.username}/follow`);
        await b.client.post(`/v1/users/${a.username}/follow`);
        expect((await inbox(a)).items).toHaveLength(1);
        expect((await inbox(b)).items).toHaveLength(0); // you are never notified about your own actions
      });

      it("sends follow requests to people with followers-only profiles", async () => {
        const a = await makePerson(ctx, { prefs: { profileVisibility: "followers" } });
        const b = await makePerson(ctx);
        await b.client.post(`/v1/users/${a.username}/follow`);
        expect(await kinds(a)).toEqual(["follow_request"]);
      });

      it("folds many reactions to one post into one line with a count", async () => {
        const a = await makePerson(ctx);
        const others = [await makePerson(ctx), await makePerson(ctx), await makePerson(ctx)];
        const post = await text(a, "react to me");
        for (const o of others) expect((await react(o, post.id)).statusCode).toBe(200);
        // Changing your mind is not a new event; reacting to your own post is not notified at all.
        await react(others[0] as Person, post.id, "love");
        await react(a, post.id);
        const n = await inbox(a);
        expect(n.items).toHaveLength(1);
        expect(n.items[0]).toMatchObject({ kind: "reaction", count: 3, postId: post.id });
        expect(n.unread).toBe(1);
        // After it is read, the next reaction starts a fresh line.
        await a.client.post(`/v1/notifications/${n.items[0]?.id}/read`);
        await react(await makePerson(ctx), post.id);
        expect((await inbox(a)).items).toHaveLength(2);
      });

      it("notifies the author of text and voice replies", async () => {
        const a = await makePerson(ctx);
        const b = await makePerson(ctx);
        const post = await text(a, "talk to me");
        expect((await reply(b, post.id, "hello")).statusCode).toBe(201);
        const q = new URLSearchParams({ clientId: cid() });
        const v = await b.client.upload(
          "POST",
          `/v1/posts/${post.id}/replies/voice?${q}`,
          wav(2),
          "v.wav",
          "audio/wav",
        );
        expect(v.statusCode, v.body).toBe(201);
        const n = await inbox(a);
        expect(n.items.map((i) => i.kind).sort()).toEqual(["reply", "voice_reply"]);
        expect(n.items.every((i) => i.postId === post.id)).toBe(true);
      });

      it("notifies mentioned people only when they can see the post", async () => {
        const a = await makePerson(ctx);
        const friend = await makePerson(ctx);
        const stranger = await makePerson(ctx);
        const mention = await text(
          a,
          `hello @${friend.username} and @${a.username} and @nobody_here_x`,
        );
        expect(await kinds(friend)).toEqual(["mention"]);
        expect((await inbox(friend)).items[0]).toMatchObject({
          postId: mention.id,
          actor: { username: a.username },
        });
        expect(await kinds(a)).toEqual([]);
        // A private post must not tell anyone it exists.
        await text(a, `secret for @${stranger.username}`, { audience: "private" });
        expect(await kinds(stranger)).toEqual([]);
        // Followers-only: only followers learn of it.
        const f = await makePerson(ctx);
        await text(a, `@${f.username} @${stranger.username} followers only`, {
          audience: "followers",
        });
        expect(await kinds(f)).toEqual([]);
        await f.client.post(`/v1/users/${a.username}/follow`);
        await text(a, `@${f.username} now you follow`, { audience: "followers" });
        expect(await kinds(f)).toEqual(["mention"]);
      });

      it("limits mentions per post and ignores email addresses", async () => {
        const a = await makePerson(ctx);
        const people = await Promise.all(Array.from({ length: 7 }, () => makePerson(ctx)));
        await text(a, people.map((p) => `@${p.username}`).join(" "));
        const told = (await Promise.all(people.map(async (p) => (await kinds(p)).length))).reduce(
          (x, y) => x + y,
          0,
        );
        expect(told).toBe(5);
        const other = await makePerson(ctx);
        await text(a, `mail me at me@${other.username}.example.com`);
        expect(await kinds(other)).toEqual([]);
        expect(extractMentions("hi @Ann_Lee, @ann_lee! (@bob99) a@b.co @@x_y")).toEqual([
          "ann_lee",
          "bob99",
        ]);
      });

      it("sends one line per conversation for messages and clears it when read", async () => {
        const { a, b, conv } = await establishedPair(ctx, makePerson);
        await ctx.db.execute(sql`truncate table notifications`);
        for (let i = 0; i < 3; i++) expect((await say(a, conv, `msg ${i}`)).statusCode).toBe(201);
        const n = await inbox(b);
        expect(n.items).toHaveLength(1);
        expect(n.items[0]).toMatchObject({ kind: "message", count: 3, conversationId: conv });
        expect(JSON.stringify(n)).not.toContain("msg 0"); // never message content
        expect((await b.client.post(`/v1/conversations/${conv}/read`)).statusCode).toBeLessThan(
          300,
        );
        expect((await inbox(b)).unread).toBe(0);
        // Muting silences it.
        await b.client.patch(`/v1/conversations/${conv}`, { muted: true });
        await say(a, conv, "quiet please");
        expect((await inbox(b)).items.filter((i) => !i.read)).toHaveLength(0);
      });

      it("covers conversation, group and community invitations", async () => {
        const a = await makePerson(ctx);
        const b = await makePerson(ctx, { prefs: { whoCanMessage: "everyone" } });
        expect(
          (await a.client.post("/v1/invitations", { username: b.username, note: "Hi!" }))
            .statusCode,
        ).toBe(201);
        expect(await kinds(b)).toEqual(["invitation"]);
        const inv =
          (await b.client.get("/v1/invitations")).json().received?.[0] ??
          (await b.client.get("/v1/invitations")).json().invitations?.[0];
        if (inv) {
          await b.client.post(`/v1/invitations/${inv.id}/accept`);
          expect(await kinds(a)).toContain("invitation_accepted");
        }
        const g = await a.client.post("/v1/groups", { title: "Friends", usernames: [b.username] });
        expect(g.statusCode, g.body).toBe(201);
        expect(await kinds(b)).toContain("group_invite");

        const slug = `c-${uniq()}`;
        await a.client.post("/v1/communities", { slug, name: "Invite club", access: "private" });
        await a.client.post(`/v1/communities/${slug}/invitations`, { username: b.username });
        const nb = await inbox(b);
        const ci = nb.items.find((i) => i.kind === "community_invite");
        expect(ci?.community).toEqual({ slug, name: "Invite club" });
      });

      it("tells moderators about join requests and members about decisions", async () => {
        const owner = await makePerson(ctx);
        const mod = await makePerson(ctx);
        const asker1 = await makePerson(ctx);
        const asker2 = await makePerson(ctx);
        const slug = `c-${uniq()}`;
        await owner.client.post("/v1/communities", {
          slug,
          name: "Gate keepers",
          access: "private",
        });
        await mod.client.post(`/v1/communities/${slug}/join`);
        await owner.client.post(`/v1/communities/${slug}/requests/${mod.username}/approve`);
        expect((await kinds(mod)).includes("community_approved")).toBe(true);
        await owner.client.put(`/v1/communities/${slug}/members/${mod.username}/role`, {
          role: "moderator",
        });
        expect((await kinds(mod)).includes("community_role")).toBe(true);
        await asker1.client.post(`/v1/communities/${slug}/join`);
        await asker2.client.post(`/v1/communities/${slug}/join`);
        // The owner also heard about the moderator's own earlier request (3 in total); the moderator, 2.
        for (const [staff, count] of [
          [owner, 3],
          [mod, 2],
        ] as const) {
          const line = (await inbox(staff)).items.find((i) => i.kind === "community_request");
          expect(line, staff.username).toMatchObject({ count });
        }
        // Members hear about a removal, with the reason, but never about moderators' private notes.
        const poster = asker1;
        await owner.client.post(`/v1/communities/${slug}/requests/${poster.username}/approve`);
        const p = (await (
          await poster.client.post("/v1/posts", {
            body: "off topic",
            audience: "public",
            clientId: cid(),
            community: slug,
          })
        ).json().post) as PostDto;
        await mod.client.post(`/v1/communities/${slug}/posts/${p.id}/remove`, {
          reason: "Not relevant here",
        });
        const removed = (await inbox(poster)).items.find((i) => i.kind === "community_removed");
        expect(removed?.data).toMatchObject({ action: "post", reason: "Not relevant here" });
      });

      it("tells opted-in members about new discussions, as one line", async () => {
        const owner = await makePerson(ctx);
        const watcher = await makePerson(ctx);
        const quiet = await makePerson(ctx);
        const slug = `c-${uniq()}`;
        await owner.client.post("/v1/communities", { slug, name: "Busy place" });
        await watcher.client.post(`/v1/communities/${slug}/join`);
        await quiet.client.post(`/v1/communities/${slug}/join`);
        const set = await watcher.client.patch(`/v1/communities/${slug}/me`, {
          notifyDiscussions: true,
        });
        expect((set.json().community as CommunityDto).me.notifyDiscussions).toBe(true);
        for (let i = 0; i < 3; i++)
          await owner.client.post("/v1/posts", {
            body: `topic ${i}`,
            audience: "public",
            clientId: cid(),
            community: slug,
          });
        const n = (await inbox(watcher)).items.filter((i) => i.kind === "community_discussion");
        expect(n).toHaveLength(1);
        expect(n[0]).toMatchObject({ count: 3, community: { slug } });
        expect(await kinds(quiet)).toEqual([]); // off by default: no activity loop unless chosen
        expect(await kinds(owner)).toEqual([]);
      });
    });

    describe("preferences and blocks", () => {
      it("each switch silences exactly its own kind", async () => {
        const a = await makePerson(ctx, {
          prefs: {
            notifyNewFollower: false,
            notifyReactions: false,
            notifyReplies: false,
            notifyMentions: false,
          },
        });
        const b = await makePerson(ctx);
        await b.client.post(`/v1/users/${a.username}/follow`);
        const post = await text(a, "silent");
        await react(b, post.id);
        await reply(b, post.id, "hi");
        await text(b, `hey @${a.username}`);
        expect(await kinds(a)).toEqual([]);
        // Turn one back on and only that kind arrives.
        await a.client.patch("/v1/me/preferences", { notifyReactions: true });
        await react(await makePerson(ctx), post.id);
        expect(await kinds(a)).toEqual(["reaction"]);
      });

      it("exposes the new switches, with reminders off by default", async () => {
        const a = await makePerson(ctx);
        const prefs = (await a.client.get("/v1/me/preferences")).json().preferences;
        expect(prefs).toMatchObject({
          notifyReactions: true,
          notifyReplies: true,
          notifyMentions: true,
          notifyCommunity: true,
          notifyReminders: false,
        });
        expect(
          (await a.client.patch("/v1/me/preferences", { notifyCommunity: "yes" })).statusCode,
        ).toBe(400);
      });

      it("never notifies across a block, in either direction", async () => {
        const a = await makePerson(ctx);
        const b = await makePerson(ctx);
        const post = await text(a, "blocked?");
        await a.client.post(`/v1/users/${b.username}/block`);
        expect((await react(b, post.id)).statusCode).toBeGreaterThanOrEqual(400);
        await text(b, `@${a.username} hello`);
        expect(await kinds(a)).toEqual([]);
        const c = await makePerson(ctx);
        const cp = await text(c, "mine");
        await c.client.post(`/v1/users/${b.username}/block`);
        await text(c, `@${b.username} sorry`);
        expect(await kinds(b)).toEqual([]);
        void cp;
      });

      it("does not notify people whose accounts are not active", async () => {
        const a = await makePerson(ctx);
        const b = await makePerson(ctx);
        await ctx.db.execute(
          sql`update users set status = 'pending_deletion' where id = ${a.userId}`,
        );
        await b.client.post(`/v1/users/${a.username}/follow`);
        const c = await ctx.db.execute<{ n: number }>(
          sql`select count(*)::int as n from notifications where user_id = ${a.userId}`,
        );
        expect(c.rows[0]?.n).toBe(0);
      });
    });

    describe("the notification center: authorization, read state, paging", () => {
      it("is private to the signed-in person", async () => {
        const a = await makePerson(ctx);
        const b = await makePerson(ctx);
        const c = await makePerson(ctx);
        await b.client.post(`/v1/users/${a.username}/follow`);
        const mine = (await inbox(a)).items[0];
        expect((await anon().get("/v1/notifications")).statusCode).toBe(401);
        expect((await anon().get("/v1/notifications/unread-count")).statusCode).toBe(401);
        expect((await anon().post("/v1/notifications/read-all")).statusCode).toBe(401);
        // Someone else's id is exactly like a missing one, and nothing changes.
        expect((await c.client.post(`/v1/notifications/${mine?.id}/read`)).statusCode).toBe(404);
        expect((await c.client.post(`/v1/notifications/${cid()}/read`)).statusCode).toBe(404);
        expect((await c.client.post("/v1/notifications/not-a-uuid/read")).statusCode).toBe(400);
        expect((await inbox(a)).unread).toBe(1);
        // Another person's read-all and listing never touch or show mine.
        expect((await c.client.post("/v1/notifications/read-all")).statusCode).toBe(200);
        expect((await inbox(a)).unread).toBe(1);
        expect((await inbox(c)).items).toEqual([]);
        expect(
          ((await c.client.get("/v1/notifications/unread-count")).json() as { unread: number })
            .unread,
        ).toBe(0);
        // A cursor from my list can't be used to peek at someone else's.
        const cur = Buffer.from(
          JSON.stringify({ at: new Date().toISOString(), id: cid() }),
        ).toString("base64url");
        expect((await inbox(c, `?cursor=${cur}`)).items).toEqual([]);
        expect((await c.client.get("/v1/notifications?cursor=garbage")).statusCode).toBe(400);
        expect((await c.client.get("/v1/notifications?limit=500")).statusCode).toBe(400);
        expect(String((await a.client.get("/v1/notifications")).headers["cache-control"])).toMatch(
          /no-store/,
        );
      });

      it("marks one or all as read and filters unread", async () => {
        const a = await makePerson(ctx);
        const post = await text(a, "p");
        for (const _ of [1, 2, 3])
          await (await makePerson(ctx)).client.post(`/v1/users/${a.username}/follow`);
        await reply(await makePerson(ctx), post.id, "hi");
        const all = await inbox(a);
        expect(all.items).toHaveLength(4);
        expect(all.unread).toBe(4);
        const r1 = await a.client.post(`/v1/notifications/${all.items[0]?.id}/read`);
        expect(r1.json()).toEqual({ unread: 3 });
        expect((await a.client.post(`/v1/notifications/${all.items[0]?.id}/read`)).json()).toEqual({
          unread: 3,
        });
        expect((await inbox(a, "?unread=true")).items).toHaveLength(3);
        expect((await a.client.post("/v1/notifications/read-all")).json()).toEqual({ unread: 0 });
        expect((await inbox(a, "?unread=true")).items).toHaveLength(0);
        expect((await inbox(a)).items).toHaveLength(4);
      });

      it("pages without gaps or repeats and pushes the unread count live", async () => {
        const a = await makePerson(ctx);
        const seen: unknown[] = [];
        const off = ctx.hub.send.bind(ctx.hub);
        ctx.hub.send = (uid, ev) => {
          if (uid === a.userId) seen.push(ev);
          return off(uid, ev);
        };
        for (let i = 0; i < 12; i++)
          await (await makePerson(ctx)).client.post(`/v1/users/${a.username}/follow`);
        expect(seen.at(-1)).toEqual({ type: "notification.new", unread: 12 });
        ctx.hub.send = off;
        const ids: string[] = [];
        let cursor: string | null = null;
        do {
          const page: NotificationsPage = await inbox(
            a,
            `?limit=5${cursor ? `&cursor=${cursor}` : ""}`,
          );
          ids.push(...page.items.map((i) => i.id));
          cursor = page.nextCursor;
        } while (cursor);
        expect(ids).toHaveLength(12);
        expect(new Set(ids).size).toBe(12);
      });

      it("hides notifications about posts that no longer exist", async () => {
        const a = await makePerson(ctx);
        const post = await text(a, "soon gone");
        await react(await makePerson(ctx), post.id);
        expect(await kinds(a)).toEqual(["reaction"]);
        await a.client.del(`/v1/posts/${post.id}`);
        expect(await kinds(a)).toEqual([]);
      });

      it("purges old notifications", async () => {
        const a = await makePerson(ctx);
        await (await makePerson(ctx)).client.post(`/v1/users/${a.username}/follow`);
        await ctx.db.execute(
          sql`update notifications set read_at = now() - interval '100 days', created_at = now() - interval '100 days' where user_id = ${a.userId}`,
        );
        const { purgeAccounts } = await import("../src/modules/auth/purge");
        await purgeAccounts({
          db: ctx.db,
          env: ctx.env,
          storage: ctx.storage,
          log: console as never,
        });
        expect((await inbox(a)).items).toEqual([]);
      });
    });

    describe("push notifications", () => {
      it("are off, and say so, until the operator configures keys", async () => {
        const a = await makePerson(ctx);
        expect((await anon().get("/v1/push/config")).json()).toEqual({
          enabled: false,
          publicKey: null,
        });
        const r = await a.client.post("/v1/push/subscriptions", {
          endpoint: "https://fcm.googleapis.com/fcm/send/abc",
        });
        expect(r.statusCode).toBe(404);
      });

      it("subscribe only to real push services and sign empty pushes correctly", async () => {
        const keys = generateVapidKeys();
        const pctx = await createTestContext({
          VAPID_PUBLIC_KEY: keys.publicKey,
          VAPID_PRIVATE_KEY: keys.privateKey,
          VAPID_SUBJECT: "mailto:ops@example.com",
        });
        try {
          const calls: { url: string; init: RequestInit }[] = [];
          let status = 201;
          pctx.app.notifications.push.setFetch(async (url, init) => {
            calls.push({ url, init });
            return { status };
          });
          const a = await makePerson(pctx);
          const b = await makePerson(pctx);
          expect((await a.client.get("/v1/push/config")).json()).toEqual({
            enabled: true,
            publicKey: keys.publicKey,
          });
          expect(
            (
              await anon().post("/v1/push/subscriptions", {
                endpoint: "https://fcm.googleapis.com/x",
              })
            ).statusCode,
          ).toBe(401);
          for (const bad of [
            "http://fcm.googleapis.com/x",
            "https://evil.example.com/x",
            "https://169.254.169.254/latest",
            "https://localhost/x",
            "https://user:pw@fcm.googleapis.com/x",
            "not a url",
          ])
            expect(
              (await a.client.post("/v1/push/subscriptions", { endpoint: bad })).statusCode,
              bad,
            ).toBe(400);
          const endpoint = "https://fcm.googleapis.com/fcm/send/device-1";
          const sub = await a.client.post("/v1/push/subscriptions", {
            endpoint,
            keys: { p256dh: "x", auth: "y" },
          });
          expect(sub.statusCode).toBe(201);
          // Stores the endpoint only: no encryption keys.
          const row = await pctx.db.execute<Record<string, unknown>>(
            sql`select * from push_subscriptions where user_id = ${a.userId}`,
          );
          expect(Object.keys(row.rows[0] ?? {}).sort()).toEqual([
            "created_at",
            "endpoint",
            "failures",
            "id",
            "last_success_at",
            "updated_at",
            "user_id",
          ]);

          await b.client.post(`/v1/users/${a.username}/follow`);
          await new Promise((r) => setTimeout(r, 50));
          expect(calls).toHaveLength(1);
          const call = calls[0] as { url: string; init: RequestInit };
          expect(call.url).toBe(endpoint);
          const h = call.init.headers as Record<string, string>;
          expect(call.init.body).toBeUndefined(); // nothing about the notification leaves VEYA
          expect(h["content-length"]).toBe("0");
          const m = /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/.exec(
            h.authorization ?? "",
          );
          expect(m?.[4]).toBe(keys.publicKey);
          const claims = JSON.parse(Buffer.from(m?.[2] as string, "base64url").toString());
          expect(claims).toMatchObject({
            aud: "https://fcm.googleapis.com",
            sub: "mailto:ops@example.com",
          });
          expect(claims.exp * 1000).toBeGreaterThan(Date.now());
          expect(claims.exp * 1000).toBeLessThanOrEqual(Date.now() + 12.1 * 3600_000);
          // The token verifies against the published public key.
          const pub = Buffer.from(keys.publicKey, "base64url");
          const { createPublicKey } = await import("node:crypto");
          const pk = createPublicKey({
            key: {
              kty: "EC",
              crv: "P-256",
              x: pub.subarray(1, 33).toString("base64url"),
              y: pub.subarray(33).toString("base64url"),
            },
            format: "jwk",
          });
          const ok = createVerify("SHA256")
            .update(`${m?.[1]}.${m?.[2]}`)
            .verify(
              { key: pk, dsaEncoding: "ieee-p1363" },
              Buffer.from(m?.[3] as string, "base64url"),
            );
          expect(ok).toBe(true);

          // No push while the person has VEYA open; none for a collapsed repeat.
          pctx.hub.isOnline = () => true;
          await (await makePerson(pctx)).client.post(`/v1/users/${a.username}/follow`);
          await new Promise((r) => setTimeout(r, 50));
          expect(calls).toHaveLength(1);
          pctx.hub.isOnline = () => false;

          // A dead endpoint is forgotten.
          status = 410;
          await (await makePerson(pctx)).client.post(`/v1/users/${a.username}/follow`);
          await new Promise((r) => setTimeout(r, 50));
          const left = await pctx.db.execute<{ n: number }>(
            sql`select count(*)::int as n from push_subscriptions where user_id = ${a.userId}`,
          );
          expect(left.rows[0]?.n).toBe(0);
          // Unsubscribing is idempotent and only affects the caller's own device.
          await a.client.post("/v1/push/subscriptions", { endpoint });
          expect((await b.client.del("/v1/push/subscriptions", { endpoint })).statusCode).toBe(204);
          const still = await pctx.db.execute<{ n: number }>(
            sql`select count(*)::int as n from push_subscriptions where user_id = ${a.userId}`,
          );
          expect(still.rows[0]?.n).toBe(1);
          expect((await a.client.del("/v1/push/subscriptions", { endpoint })).statusCode).toBe(204);
        } finally {
          await pctx.close();
        }
      });

      it("validates endpoints and builds tokens deterministically", () => {
        expect(allowedEndpoint("https://updates.push.services.mozilla.com/wpush/v2/x")).toBe(true);
        expect(allowedEndpoint("https://wns2-par02p.notify.windows.com/w/?token=x")).toBe(true);
        expect(allowedEndpoint("https://web.push.apple.com/x")).toBe(true);
        expect(allowedEndpoint("https://fcm.googleapis.com.evil.com/x")).toBe(false);
        const k = generateVapidKeys();
        expect(Buffer.from(k.publicKey, "base64url")).toHaveLength(65);
        const t = vapidAuthorization("https://fcm.googleapis.com", k, "mailto:a@b.c", 1_000_000);
        expect(t).toContain(`k=${k.publicKey}`);
      });
    });

    describe("conversation prompts and reminders", () => {
      it("picks the same prompt for everyone on a given day and rotates", () => {
        const a = dailyPrompt(new Date("2026-11-25T01:00:00Z"));
        expect(dailyPrompt(new Date("2026-11-25T23:59:00Z"))).toEqual(a);
        expect(dailyPrompt(new Date("2026-11-26T00:01:00Z"))).not.toEqual(a);
        const w = weeklyChallenge(new Date("2026-11-25T12:00:00Z")); // a Wednesday
        expect(new Date(w.startsAt).getUTCDay()).toBe(1);
        expect(new Date(w.endsAt).getTime() - new Date(w.startsAt).getTime()).toBe(7 * 86_400_000);
        expect(weeklyChallenge(new Date("2026-11-29T23:00:00Z")).id).toBe(w.id);
        expect(weeklyChallenge(new Date("2026-11-30T00:01:00Z")).id).not.toBe(w.id);
      });

      it("serves today's prompt publicly and counts public answers, not who gave them", async () => {
        const a = await makePerson(ctx);
        const before = ((await anon().get("/v1/prompts/today")).json() as PromptsDto).daily.answers;
        await text(a, "my answer #dailytopic");
        await text(a, "private answer #dailytopic", { audience: "private" });
        const now = (await anon().get("/v1/prompts/today")).json() as PromptsDto;
        expect(now.daily).toMatchObject({ tag: "dailytopic", answers: before + 1 });
        expect(now.weekly.tag).toBe("musicalchallenge");
        expect(JSON.stringify(now)).not.toContain(a.username);
      });

      it("reminds only people who opted in, about something real, at most once a week", async () => {
        const a = await makePerson(ctx, {
          prefs: { whoCanMessage: "everyone", notifyReminders: true },
        });
        const off = await makePerson(ctx, { prefs: { whoCanMessage: "everyone" } });
        const sender = await makePerson(ctx);
        for (const target of [a, off])
          await sender.client.post("/v1/invitations", { username: target.username });
        const run = () => ctx.app.notifications.sendReminders();
        expect(await run()).toBe(0); // too fresh: nobody is waiting yet
        await ctx.db.execute(
          sql`update invitations set created_at = now() - interval '3 days' where sender_id = ${sender.userId}`,
        );
        expect(await run()).toBe(1);
        expect(await kinds(a)).toContain("reminder");
        expect((await inbox(a)).items.find((i) => i.kind === "reminder")?.data).toMatchObject({
          about: "invitation",
        });
        expect(await kinds(off)).not.toContain("reminder"); // reminders are opt-in
        expect(await run()).toBe(0); // and never twice in a week
        const sender2 = await makePerson(ctx);
        await sender2.client.post("/v1/invitations", { username: a.username });
        await ctx.db.execute(
          sql`update invitations set created_at = now() - interval '3 days' where sender_id = ${sender2.userId}`,
        );
        expect(await run()).toBe(0);
        await ctx.db.execute(
          sql`update notifications set created_at = now() - interval '8 days' where user_id = ${a.userId} and kind = 'reminder'`,
        );
        // A week later a DIFFERENT waiting invitation may be reminded about, but never the same one twice.
        expect(await run()).toBe(1);
        expect(await run()).toBe(0);
        const refs = (await inbox(a)).items.filter((i) => i.kind === "reminder").length;
        expect(refs).toBe(2);
      });
    });

    describe("measuring genuine connection", () => {
      it("counts repeat conversations and connections that turned into talk, as aggregates", async () => {
        await ctx.db.execute(sql`truncate table messages cascade`);
        const { a, b, conv } = await establishedPair(ctx, makePerson);
        // The pair writes on two different days; a one-day exchange doesn't count as "repeat".
        await ctx.db.execute(
          sql`update messages set created_at = now() - interval '2 days' where id = (select id from messages where conversation_id = ${conv} order by created_at limit 1)`,
        );
        const c = await makePerson(ctx, { prefs: { whoCanMessage: "everyone" } });
        const oneDay = await openDirect(a, c);
        await say(a, oneDay, "hi");
        await say(c, oneDay, "hello");
        await a.client.post(`/v1/users/${b.username}/follow`);
        await b.client.post(`/v1/users/${a.username}/follow`);
        const m = await retentionMetrics(ctx.db, 7);
        expect(m.repeat_conversations).toBe(1);
        expect(m.two_way_conversations).toBeGreaterThanOrEqual(2);
        expect(m.new_mutual_follows).toBeGreaterThanOrEqual(1);
        expect(m.new_connections_that_talked).toBeGreaterThanOrEqual(1);
        expect(m.shareOfNewConnectionsThatTalked).toBeGreaterThan(0);
        expect(JSON.stringify(m)).not.toMatch(/username|email|user_id/);
        expect(m.notifications_created).toBeGreaterThan(0);
      });
    });
  },
);
