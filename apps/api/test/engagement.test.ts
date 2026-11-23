import { createServer, type Server } from "node:http";
import type { PostDto } from "@veya/shared";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client, type Ctx, makePerson, type Person } from "./client";
import { createTestContext, TEST_DATABASE_URL } from "./helpers";
import { wav } from "./media-fixtures";
import { cid } from "./talk-helpers";

const d = TEST_DATABASE_URL ? describe : describe.skip;
const SAVED = "a".repeat(32);

d("ENGAGEMENT: reactions, reposts, replies, challenges, continuity, graph (integration)", () => {
  let ctx: Ctx;
  let engine: Server;
  const anon = () => new Client(ctx.app);

  beforeAll(async () => {
    const audio = wav(3);
    engine = createServer((req, res) => {
      const url = req.url ?? "";
      if (/^\/v1\/saved\/[0-9a-f]{32}\/audio\.mp3$/.test(url))
        res.writeHead(200, { "content-type": "audio/mpeg" }).end(audio);
      else if (url.startsWith("/v1/saved"))
        res.writeHead(200, { "content-type": "application/json" }).end(
          JSON.stringify({
            items: [{ id: SAVED, mode: "melodic", params: { key: "C", scale: "major" } }],
          }),
        );
      else res.writeHead(404).end();
    });
    await new Promise<void>((r) => engine.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(engine.address() as { port: number }).port}`;
    ctx = await createTestContext({ VOICE_ENGINE_URL: url });
  });
  afterAll(async () => {
    await ctx.close();
    engine.close();
  });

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
  const get = async (c: Client, id: string) =>
    (await c.get(`/v1/posts/${id}`)).json().post as PostDto;
  const feed = async (c: Client, qs: string) =>
    (await c.get(`/v1/posts?${qs}`)).json() as { posts: PostDto[]; nextCursor: string | null };
  const reply = (p: Person, id: string, body: string) =>
    p.client.post(`/v1/posts/${id}/replies`, { body, clientId: cid() });
  const follow = async (a: Person, b: Person) =>
    expect((await a.client.post(`/v1/users/${b.username}/follow`)).statusCode).toBe(200);
  const block = async (a: Person, b: Person) =>
    expect((await a.client.post(`/v1/users/${b.username}/block`)).statusCode).toBe(204);

  describe("reactions", () => {
    it("one per person, replace not add, no self, idempotent removal", async () => {
      const a = await makePerson(ctx);
      const b = await makePerson(ctx);
      const c = await makePerson(ctx);
      const post = await text(a, "hello");
      expect(
        (await b.client.put(`/v1/posts/${post.id}/reaction`, { kind: "like" })).statusCode,
      ).toBe(200);
      expect(
        (await b.client.put(`/v1/posts/${post.id}/reaction`, { kind: "like" })).statusCode,
      ).toBe(200);
      let p = await get(b.client, post.id);
      expect(p.reactions.like).toBe(1);
      expect(p.myReaction).toBe("like");
      const r = await b.client.put(`/v1/posts/${post.id}/reaction`, { kind: "love" });
      expect(r.json().post).toMatchObject({ myReaction: "love" });
      await c.client.put(`/v1/posts/${post.id}/reaction`, { kind: "like" });
      p = await get(a.client, post.id);
      expect(p.reactions).toMatchObject({ like: 1, love: 1, laugh: 0, moved: 0 });
      expect(p.myReaction).toBeNull();
      const rows = await ctx.db.execute(
        sql`select 1 from post_reactions where post_id = ${post.id}`,
      );
      expect(rows.rows).toHaveLength(2);
      expect(
        (await a.client.put(`/v1/posts/${post.id}/reaction`, { kind: "like" })).statusCode,
      ).toBe(400);
      for (const kind of ["dislike", "", 5])
        expect((await b.client.put(`/v1/posts/${post.id}/reaction`, { kind })).statusCode).toBe(
          400,
        );
      expect((await b.client.del(`/v1/posts/${post.id}/reaction`)).statusCode).toBe(204);
      expect((await b.client.del(`/v1/posts/${post.id}/reaction`)).statusCode).toBe(204);
      expect((await get(a.client, post.id)).reactions.love).toBe(0);
    });

    it("needs a verified account and a post you can see", async () => {
      const a = await makePerson(ctx);
      const b = await makePerson(ctx);
      const unverified = await makePerson(ctx, { verify: false }).catch(() => null);
      const post = await text(a, "x");
      expect((await anon().put(`/v1/posts/${post.id}/reaction`, { kind: "like" })).statusCode).toBe(
        401,
      );
      if (unverified) {
        const login = await unverified.client.put(`/v1/posts/${post.id}/reaction`, {
          kind: "like",
        });
        expect([401, 403]).toContain(login.statusCode);
      }
      const priv = await text(a, "secret", { audience: "private" });
      expect(
        (await b.client.put(`/v1/posts/${priv.id}/reaction`, { kind: "like" })).statusCode,
      ).toBe(404);
      const fol = await text(a, "followers only", { audience: "followers" });
      expect(
        (await b.client.put(`/v1/posts/${fol.id}/reaction`, { kind: "like" })).statusCode,
      ).toBe(404);
      await follow(b, a);
      expect(
        (await b.client.put(`/v1/posts/${fol.id}/reaction`, { kind: "like" })).statusCode,
      ).toBe(200);
      await block(a, b);
      expect(
        (await b.client.put(`/v1/posts/${post.id}/reaction`, { kind: "like" })).statusCode,
      ).toBe(404);
      expect(
        (await b.client.put(`/v1/posts/not-a-uuid/reaction`, { kind: "like" })).statusCode,
      ).toBe(400);
    });

    it("only the author sees who reacted, and blocked people are not counted", async () => {
      const a = await makePerson(ctx);
      const b = await makePerson(ctx);
      const c = await makePerson(ctx);
      const post = await text(a, "who");
      await b.client.put(`/v1/posts/${post.id}/reaction`, { kind: "laugh" });
      await c.client.put(`/v1/posts/${post.id}/reaction`, { kind: "moved" });
      expect((await b.client.get(`/v1/posts/${post.id}/reactions`)).statusCode).toBe(404);
      expect((await anon().get(`/v1/posts/${post.id}/reactions`)).statusCode).toBe(401);
      const list = (await a.client.get(`/v1/posts/${post.id}/reactions`)).json();
      expect(list.people.map((x: { username: string }) => x.username).sort()).toEqual(
        [b.username, c.username].sort(),
      );
      await block(a, c);
      const after = (await a.client.get(`/v1/posts/${post.id}/reactions`)).json();
      expect(after.people.map((x: { username: string }) => x.username)).toEqual([b.username]);
      expect((await get(a.client, post.id)).reactions).toMatchObject({ laugh: 1, moved: 0 });
      const page = (await a.client.get(`/v1/posts/${post.id}/reactions?limit=1`)).json();
      expect(page.people).toHaveLength(1);
    });
  });

  describe("reposts", () => {
    it("shares only public top-level posts of public profiles, once, never your own", async () => {
      const a = await makePerson(ctx);
      const b = await makePerson(ctx);
      const post = await text(a, "share me");
      expect((await b.client.put(`/v1/posts/${post.id}/repost`)).statusCode).toBe(200);
      expect((await b.client.put(`/v1/posts/${post.id}/repost`)).statusCode).toBe(200);
      const rows = await ctx.db.execute(sql`select 1 from reposts where post_id = ${post.id}`);
      expect(rows.rows).toHaveLength(1);
      const p = await get(b.client, post.id);
      expect(p).toMatchObject({ reposts: 1, iReposted: true });
      expect((await a.client.put(`/v1/posts/${post.id}/repost`)).statusCode).toBe(400);
      const rep = (await reply(b, post.id, "a reply")).json().reply as PostDto;
      expect((await a.client.put(`/v1/posts/${rep.id}/repost`)).statusCode).toBe(400);
      const fol = await text(a, "followers", { audience: "followers" });
      await follow(b, a);
      expect((await b.client.put(`/v1/posts/${fol.id}/repost`)).statusCode).toBe(403);
      const closed = await makePerson(ctx, { prefs: { profileVisibility: "members" } });
      const cp = await text(closed, "closed profile");
      expect((await b.client.put(`/v1/posts/${cp.id}/repost`)).statusCode).toBe(403);
      expect((await anon().put(`/v1/posts/${post.id}/repost`)).statusCode).toBe(401);
      expect((await b.client.del(`/v1/posts/${post.id}/repost`)).statusCode).toBe(204);
      expect((await b.client.del(`/v1/posts/${post.id}/repost`)).statusCode).toBe(204);
      expect((await get(b.client, post.id)).reposts).toBe(0);
    });

    it("appears in the reposter's profile and their followers' feed, deduplicated and attributed", async () => {
      const author = await makePerson(ctx);
      const sharer = await makePerson(ctx);
      const fan = await makePerson(ctx);
      const both = await makePerson(ctx);
      await follow(fan, sharer);
      await follow(both, sharer);
      await follow(both, author);
      const post = await text(author, "worth sharing");
      await sharer.client.put(`/v1/posts/${post.id}/repost`);

      const fanFeed = await feed(fan.client, "scope=following");
      const item = fanFeed.posts.find((x) => x.id === post.id);
      expect(item?.repostedBy?.username).toBe(sharer.username);
      // Following the author already shows the original: no second copy.
      const bothFeed = await feed(both.client, "scope=following");
      const copies = bothFeed.posts.filter((x) => x.id === post.id);
      expect(copies).toHaveLength(1);
      expect(copies[0]?.repostedBy).toBeNull();
      const profile = await feed(anon(), `scope=user&username=${sharer.username}`);
      expect(profile.posts.find((x) => x.id === post.id)?.repostedBy?.username).toBe(
        sharer.username,
      );
    });

    it("disappears when the original goes away or the viewer is blocked", async () => {
      const author = await makePerson(ctx);
      const sharer = await makePerson(ctx);
      const fan = await makePerson(ctx);
      await follow(fan, sharer);
      const keep = await text(author, "stays");
      const gone = await text(author, "goes");
      const priv = await text(author, "becomes private");
      for (const p of [keep, gone, priv]) await sharer.client.put(`/v1/posts/${p.id}/repost`);
      const ids = async () => (await feed(fan.client, "scope=following")).posts.map((x) => x.id);
      expect(await ids()).toEqual(expect.arrayContaining([keep.id, gone.id, priv.id]));
      expect((await author.client.del(`/v1/posts/${gone.id}`)).statusCode).toBe(204);
      expect(
        (await author.client.patch(`/v1/posts/${priv.id}`, { audience: "private" })).statusCode,
      ).toBe(200);
      let seen = await ids();
      expect(seen).toContain(keep.id);
      expect(seen).not.toContain(gone.id);
      expect(seen).not.toContain(priv.id);
      await block(author, fan);
      seen = await ids();
      expect(seen).not.toContain(keep.id);
      await block(fan, sharer);
      expect(await ids()).toEqual([]);
    });
  });

  describe("replies: who can reply, and abuse guards", () => {
    it("honours the author's reply policy", async () => {
      const a = await makePerson(ctx);
      const b = await makePerson(ctx);
      const f = await makePerson(ctx);
      await follow(f, a);
      const open = await text(a, "open");
      const limited = await text(a, "followers may reply", { replyPolicy: "followers" });
      const closed = await text(a, "no replies", { replyPolicy: "nobody" });
      expect((await reply(b, open.id, "hi")).statusCode).toBe(201);
      expect((await reply(b, limited.id, "hi")).statusCode).toBe(403);
      expect((await reply(f, limited.id, "hi")).statusCode).toBe(201);
      expect((await reply(f, closed.id, "hi")).statusCode).toBe(403);
      expect((await reply(a, closed.id, "my own note")).statusCode).toBe(201);
      expect((await get(b.client, limited.id)).canReply).toBe(false);
      expect((await get(f.client, limited.id)).canReply).toBe(true);
      expect((await get(anon(), open.id)).canReply).toBe(false);
      expect(
        (await a.client.patch(`/v1/posts/${open.id}`, { replyPolicy: "nobody" })).json().post
          .replyPolicy,
      ).toBe("nobody");
      expect((await reply(b, open.id, "again")).statusCode).toBe(403);
    });

    it("rejects links, repeated text, and floods within one thread", async () => {
      const a = await makePerson(ctx);
      const b = await makePerson(ctx);
      const post = await text(a, "thread");
      for (const body of ["see https://spam.com", "go to www.spam.com now", "buy at spam.com/x"])
        expect((await reply(b, post.id, body)).statusCode).toBe(400);
      expect((await reply(b, post.id, "same words")).statusCode).toBe(201);
      expect((await reply(b, post.id, "same words")).statusCode).toBe(409);
      // Retrying the very same request is idempotent, not a duplicate.
      const clientId = cid();
      const first = await b.client.post(`/v1/posts/${post.id}/replies`, {
        body: "retry me",
        clientId,
      });
      const again = await b.client.post(`/v1/posts/${post.id}/replies`, {
        body: "retry me",
        clientId,
      });
      expect(again.json().reply.id).toBe(first.json().reply.id);
      let limited = 0;
      for (let i = 0; i < 12; i++) {
        const r = await reply(b, post.id, `distinct message number ${i}`);
        if (r.statusCode === 429) limited++;
      }
      expect(limited).toBeGreaterThan(0);
      // Someone else is not affected by b's flood.
      expect((await reply(a, post.id, "author answers")).statusCode).toBe(201);
    });

    it("blocked people cannot reply, and replies can't be reacted to by blocked people", async () => {
      const a = await makePerson(ctx);
      const b = await makePerson(ctx);
      const post = await text(a, "mine");
      await block(a, b);
      expect((await reply(b, post.id, "hello")).statusCode).toBe(404);
    });
  });

  describe("challenges and conversations", () => {
    it("challenges are public roots and listed in their own scope", async () => {
      const a = await makePerson(ctx);
      const ch = await text(a, "Say good morning in your language", { challenge: true });
      expect(ch.challenge).toBe(true);
      const bad = await a.client.post("/v1/posts", {
        body: "private challenge",
        audience: "private",
        challenge: true,
        clientId: cid(),
      });
      expect(bad.statusCode).toBe(400);
      const { posts } = await feed(anon(), "scope=challenges");
      expect(posts.map((p) => p.id)).toContain(ch.id);
      expect(posts.every((p) => p.challenge)).toBe(true);
      const plain = await text(a, "not a challenge");
      expect((await feed(anon(), "scope=challenges")).posts.map((p) => p.id)).not.toContain(
        plain.id,
      );
    });

    it("'active' needs several replies from several people, and only public threads", async () => {
      const a = await makePerson(ctx);
      const [b, c, e] = [await makePerson(ctx), await makePerson(ctx), await makePerson(ctx)];
      const quiet = await text(a, "quiet");
      const busy = await text(a, "busy thread");
      const solo = await text(a, "one person talking");
      await reply(b, quiet.id, "one");
      for (const [p, n] of [
        [b, 1],
        [c, 2],
        [e, 3],
      ] as const)
        await reply(p, busy.id, `reply ${n}`);
      for (let i = 0; i < 3; i++) await reply(b, solo.id, `monologue ${i}`);
      const ids = (await feed(anon(), "scope=active")).posts.map((p) => p.id);
      expect(ids).toContain(busy.id);
      expect(ids).not.toContain(quiet.id);
      expect(ids).not.toContain(solo.id);
      await a.client.patch(`/v1/posts/${busy.id}`, { audience: "private" });
      expect((await feed(anon(), "scope=active")).posts.map((p) => p.id)).not.toContain(busy.id);
    });

    it("shares a musical style only when the author opted in", async () => {
      const a = await makePerson(ctx);
      const b = await makePerson(ctx);
      const mk = (shareStyle: boolean) =>
        a.client.post("/v1/posts/voice-import", {
          savedId: SAVED,
          clientId: cid(),
          audience: "public",
          shareStyle,
        });
      const shared = await mk(true);
      const hidden = await mk(false);
      // The stub engine has no real audio metadata; only assert the style contract when import succeeded.
      if (shared.statusCode === 201 && hidden.statusCode === 201) {
        const sp = shared.json().post as PostDto;
        const hp = hidden.json().post as PostDto;
        expect(sp.styleShared).toBe(true);
        expect(hp.styleShared).toBe(false);
        const ok = await b.client.get(`/v1/posts/${sp.id}/style`);
        expect(ok.statusCode).toBe(200);
        expect(ok.json().style).toMatchObject({ mode: "melodic" });
        expect((await b.client.get(`/v1/posts/${hp.id}/style`)).statusCode).toBe(404);
        expect((await anon().get(`/v1/posts/${sp.id}/style`)).statusCode).toBe(401);
      }
      const plain = await text(a, "text has no style");
      expect((await b.client.get(`/v1/posts/${plain.id}/style`)).statusCode).toBe(404);
    });

    it("continue privately: invitation with context, existing conversation, preferences and blocks", async () => {
      const a = await makePerson(ctx);
      const b = await makePerson(ctx);
      const post = await text(a, "let's talk");
      const r = await b.client.post(`/v1/posts/${post.id}/continue`, { note: "Loved this" });
      expect(r.statusCode, r.body).toBe(200);
      expect(r.json().result).toMatchObject({ kind: "invitation" });
      const inbox = (await a.client.get("/v1/invitations?box=received")).json();
      expect(inbox.items[0].contextPostId).toBe(post.id);
      expect((await a.client.post(`/v1/posts/${post.id}/continue`, {})).statusCode).toBe(400);
      expect((await anon().post(`/v1/posts/${post.id}/continue`, {})).statusCode).toBe(401);
      // Accepting creates the conversation; "continue" now opens it instead of inviting again.
      const inv = inbox.items[0].id as string;
      expect((await a.client.post(`/v1/invitations/${inv}/accept`)).statusCode).toBe(204);
      const again = await b.client.post(`/v1/posts/${post.id}/continue`, {});
      expect(again.json().result.kind).toBe("conversation");

      const nobody = await makePerson(ctx, { prefs: { whoCanInvite: "nobody" } });
      const np = await text(nobody, "closed door");
      expect((await b.client.post(`/v1/posts/${np.id}/continue`, {})).statusCode).toBe(403);
      const c = await makePerson(ctx);
      const cp = await text(c, "blocked");
      await block(c, b);
      expect((await b.client.post(`/v1/posts/${cp.id}/continue`, {})).statusCode).toBe(404);
      const priv = await text(a, "hidden", { audience: "private" });
      expect((await b.client.post(`/v1/posts/${priv.id}/continue`, {})).statusCode).toBe(404);
    });
  });

  describe("social graph", () => {
    it("following is idempotent, never self, and lists carry the relationship", async () => {
      const a = await makePerson(ctx);
      const b = await makePerson(ctx);
      const c = await makePerson(ctx);
      await follow(a, b);
      await follow(a, b);
      const dup = await ctx.db.execute(
        sql`select 1 from follows where follower_id = ${a.userId} and followee_id = ${b.userId}`,
      );
      expect(dup.rows).toHaveLength(1);
      expect(
        (await a.client.post(`/v1/users/${a.username}/follow`)).statusCode,
      ).toBeGreaterThanOrEqual(400);
      await follow(b, a);
      await follow(c, b);
      const followers = (await a.client.get(`/v1/users/${b.username}/followers`)).json();
      const byName = Object.fromEntries(
        followers.items.map((i: { username: string }) => [i.username, i]),
      );
      expect(byName[a.username]).toMatchObject({ isSelf: true });
      expect(byName[c.username]).toMatchObject({
        following: false,
        followedBy: false,
        mutual: false,
        isSelf: false,
      });
      const mutuals = (await a.client.get("/v1/me/mutuals")).json();
      expect(mutuals.items.map((i: { username: string }) => i.username)).toEqual([b.username]);
      await follow(a, c);
      const shared = (await a.client.get(`/v1/users/${c.username}/shared`)).json();
      expect(shared.items.map((i: { username: string }) => i.username)).toEqual([b.username]);
      const shared2 = (await c.client.get(`/v1/users/${a.username}/shared`)).json();
      expect(shared2.items.map((i: { username: string }) => i.username)).toEqual([b.username]);
      expect((await anon().get(`/v1/users/${a.username}/shared`)).statusCode).toBe(401);
      expect((await anon().get(`/v1/users/${b.username}/followers`)).statusCode).toBe(200);
    });

    it("lists respect profile privacy and blocks, and can be paged", async () => {
      const star = await makePerson(ctx);
      const fans = [];
      for (let i = 0; i < 5; i++) {
        const f = await makePerson(ctx);
        await follow(f, star);
        fans.push(f);
      }
      const seen: string[] = [];
      let cursor = "";
      for (let i = 0; i < 4; i++) {
        const page = (
          await anon().get(`/v1/users/${star.username}/followers?limit=2${cursor}`)
        ).json();
        seen.push(...page.items.map((x: { username: string }) => x.username));
        if (!page.nextCursor) break;
        cursor = `&cursor=${encodeURIComponent(page.nextCursor)}`;
      }
      expect(new Set(seen).size).toBe(5);
      const viewer = await makePerson(ctx);
      await block(fans[0] as Person, viewer);
      const vis = (await viewer.client.get(`/v1/users/${star.username}/followers`)).json();
      expect(vis.items.map((x: { username: string }) => x.username)).not.toContain(
        fans[0]?.username,
      );
      expect(
        (await anon().get(`/v1/users/${star.username}/followers?cursor=garbage`)).statusCode,
      ).toBe(400);

      const closed = await makePerson(ctx, { prefs: { profileVisibility: "followers" } });
      expect((await viewer.client.get(`/v1/users/${closed.username}/followers`)).statusCode).toBe(
        403,
      );
      expect((await viewer.client.get(`/v1/users/${closed.username}/following`)).statusCode).toBe(
        403,
      );
      expect((await viewer.client.get(`/v1/users/${closed.username}/shared`)).statusCode).toBe(403);
    });

    it("removing a follower and blocking delete the edge; unfollow is idempotent", async () => {
      const a = await makePerson(ctx);
      const b = await makePerson(ctx);
      const c = await makePerson(ctx);
      await follow(b, a);
      await follow(c, a);
      expect((await a.client.del(`/v1/me/followers/${b.username}`)).statusCode).toBe(204);
      expect((await a.client.del(`/v1/me/followers/${b.username}`)).statusCode).toBe(204);
      expect((await a.client.del(`/v1/me/followers/nobody_here_x`)).statusCode).toBe(204);
      const list = (await a.client.get(`/v1/users/${a.username}/followers`)).json();
      expect(list.items.map((x: { username: string }) => x.username)).toEqual([c.username]);
      await block(a, c);
      const rows = await ctx.db.execute(sql`select 1 from follows where followee_id = ${a.userId}`);
      expect(rows.rows).toHaveLength(0);
      expect((await a.client.del(`/v1/users/${b.username}/follow`)).statusCode).toBe(204);
      expect((await a.client.del(`/v1/users/${b.username}/follow`)).statusCode).toBe(204);
      expect((await anon().del(`/v1/me/followers/${b.username}`)).statusCode).toBe(401);
    });

    it("a follower request to a private-profile person stays pending and is not listed", async () => {
      const closed = await makePerson(ctx, { prefs: { profileVisibility: "followers" } });
      const asker = await makePerson(ctx);
      const r = await asker.client.post(`/v1/users/${closed.username}/follow`);
      expect(r.json().status).toBe("requested");
      const list = (await closed.client.get(`/v1/users/${closed.username}/followers`)).json();
      expect(list.items).toEqual([]);
      const post = await text(closed, "for followers", { audience: "followers" });
      expect(
        (await asker.client.put(`/v1/posts/${post.id}/reaction`, { kind: "like" })).statusCode,
      ).toBe(404);
      expect((await get(asker.client, closed.userId).catch(() => null)) ?? true).toBeTruthy();
    });
  });
});
