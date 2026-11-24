import type { DiscoverPage, PostDto, SearchResult, TopicsDto } from "@veya/shared";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client, type Ctx, makePerson, type Person, uniq } from "./client";
import { createTestContext, TEST_DATABASE_URL } from "./helpers";
import { wav } from "./media-fixtures";
import { setupProfile } from "./meet-helpers";
import { cid } from "./talk-helpers";

const d = TEST_DATABASE_URL ? describe : describe.skip;
const qs = (o: Record<string, string | number>) =>
  new URLSearchParams(
    Object.fromEntries(Object.entries(o).map(([k, v]) => [k, String(v)])),
  ).toString();

d("DISCOVER: tags, search, ranked feeds, topics, analytics (integration)", () => {
  let ctx: Ctx;
  const anon = () => new Client(ctx.app);
  beforeAll(async () => {
    ctx = await createTestContext();
  });
  afterAll(async () => {
    await ctx.close();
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
  const voice = async (p: Person, caption = "") => {
    const r = await p.client.upload(
      "POST",
      `/v1/posts/voice?${qs({ clientId: cid(), audience: "public", caption })}`,
      wav(3),
      "v.wav",
      "audio/wav",
    );
    expect(r.statusCode, r.body).toBe(201);
    return r.json().post as PostDto;
  };
  const posts = async (c: Client, o: Record<string, string>) =>
    (await c.get(`/v1/posts?${qs({ scope: "latest", ...o })}`)).json().posts as PostDto[];
  const discover = async (c: Client, o: Record<string, string | number> = {}) => {
    const r = await c.get(`/v1/discover/feed?${qs(o)}`);
    expect(r.statusCode, r.body).toBe(200);
    return r.json() as DiscoverPage;
  };
  const search = async (c: Client, o: Record<string, string | number>) =>
    (await c.get(`/v1/search?${qs(o)}`)).json() as SearchResult;
  const follow = async (a: Person, b: Person) =>
    expect((await a.client.post(`/v1/users/${b.username}/follow`)).statusCode).toBe(200);
  const block = async (a: Person, b: Person) =>
    expect((await a.client.post(`/v1/users/${b.username}/block`)).statusCode).toBe(204);
  const reply = (p: Person, id: string, body: string) =>
    p.client.post(`/v1/posts/${id}/replies`, { body, clientId: cid() });
  const tagsOf = async (id: string) =>
    (
      await ctx.db.execute<{ tag: string }>(
        sql`select tag from post_tags where post_id = ${id} order by tag`,
      )
    ).rows.map((r) => r.tag);

  describe("hashtags and kind filters", () => {
    it("tags follow the text through create, edit and delete", async () => {
      const a = await makePerson(ctx);
      const t = `tg${uniq()}`;
      const p = await text(a, `Evening #${t.toUpperCase()} and #${t} plus #second${t}`);
      expect(await tagsOf(p.id)).toEqual([t, `second${t}`].sort());
      await a.client.patch(`/v1/posts/${p.id}`, { body: `now only #third${t}` });
      expect(await tagsOf(p.id)).toEqual([`third${t}`]);
      expect((await posts(anon(), { tag: `third${t}` })).map((x) => x.id)).toEqual([p.id]);
      expect(await posts(anon(), { tag: t })).toEqual([]);
      expect((await a.client.del(`/v1/posts/${p.id}`)).statusCode).toBe(204);
      expect(await tagsOf(p.id)).toEqual([]);
      expect((await anon().get(`/v1/posts?tag=${encodeURIComponent("a b")}`)).statusCode).toBe(400);
    });

    it("tags on voice captions and the tag filter respect visibility", async () => {
      const a = await makePerson(ctx);
      const b = await makePerson(ctx);
      const t = `vc${uniq()}`;
      const v = await voice(a, `my first take #${t}`);
      const hidden = await text(a, `secret #${t}`, { audience: "private" });
      expect((await posts(b.client, { tag: t })).map((x) => x.id)).toEqual([v.id]);
      expect((await posts(a.client, { tag: t, scope: "mine" })).map((x) => x.id).sort()).toEqual(
        [v.id, hidden.id].sort(),
      );
    });

    it("filters by kind: text, natural voice and musical voice", async () => {
      const a = await makePerson(ctx);
      const t = `kd${uniq()}`;
      const tx = await text(a, `words #${t}`);
      const nat = await voice(a, `natural #${t}`);
      const mus = await voice(a, `musical #${t}`);
      await ctx.db.execute(sql`update posts set voice_kind = 'musical' where id = ${mus.id}`);
      const ids = async (kind: string) => (await posts(anon(), { tag: t, kind })).map((x) => x.id);
      expect(await ids("text")).toEqual([tx.id]);
      expect(await ids("voice")).toEqual([nat.id]);
      expect(await ids("musical")).toEqual([mus.id]);
      expect((await ids("all")).sort()).toEqual([tx.id, nat.id, mus.id].sort());
      expect(await ids("video")).toEqual([]);
      expect((await anon().get("/v1/posts?kind=podcast")).statusCode).toBe(400);
    });
  });

  describe("search", () => {
    it("finds people by handle or name and honours privacy, blocks and discovery settings", async () => {
      const key = uniq();
      const me = await makePerson(ctx);
      const open = await makePerson(ctx, { username: `zq${key}open` });
      const closed = await makePerson(ctx, {
        username: `zq${key}closed`,
        prefs: { profileVisibility: "followers" },
      });
      const members = await makePerson(ctx, {
        username: `zq${key}members`,
        prefs: { profileVisibility: "members" },
      });
      const hidden = await makePerson(ctx, {
        username: `zq${key}hidden`,
        prefs: { discoveryVisibility: "hidden" },
      });
      const blocked = await makePerson(ctx, { username: `zq${key}blocked` });
      await block(me, blocked);
      const names = async (c: Client, q: string) =>
        (await search(c, { q, type: "people" })).people.map((p) => p.username);
      const all = await names(me.client, `zq${key}`);
      expect(all).toContain(open.username);
      expect(all).toContain(members.username);
      expect(all).not.toContain(closed.username); // followers-only profile, not a follower
      expect(all).not.toContain(hidden.username); // opted out of discovery
      expect(all).not.toContain(blocked.username);
      expect(all).not.toContain(me.username);
      expect(await names(me.client, hidden.username)).toEqual([hidden.username]); // exact handle still works
      expect(await names(me.client, `@${open.username}`)).toEqual([open.username]);
      await follow(me, closed);
      await ctx.db.execute(
        sql`update follows set status = 'active' where follower_id = ${me.userId}`,
      );
      expect(await names(me.client, `zq${key}`)).toContain(closed.username);
      // signed out: public profiles only
      const out = await names(anon(), `zq${key}`);
      expect(out).toContain(open.username);
      for (const x of [members, closed, hidden]) expect(out).not.toContain(x.username);
      // blocked the other way round is also invisible
      expect(await names(blocked.client, `zq${key}`)).not.toContain(me.username);
      // a display name word matches too
      const word = `Wordsmith${key}`;
      const named = await makePerson(ctx);
      await named.client.patch("/v1/me/profile", { displayName: `Ada ${word}` });
      expect(await names(me.client, word.toLowerCase())).toEqual([named.username]);
    });

    it("treats % and _ literally and rejects too-short or too-deep searches", async () => {
      const a = await makePerson(ctx);
      expect((await search(a.client, { q: "%%", type: "people" })).people).toEqual([]);
      expect((await anon().get("/v1/search?q=a")).statusCode).toBe(400);
      expect((await anon().get("/v1/search?q=ab&offset=101")).statusCode).toBe(400);
      expect((await anon().get("/v1/search?q=ab&type=everything")).statusCode).toBe(400);
    });

    it("finds posts by words and hashtags without leaking restricted ones", async () => {
      const a = await makePerson(ctx);
      const f = await makePerson(ctx);
      const b = await makePerson(ctx);
      const w = `quokka${uniq()}`;
      const pub = await text(a, `A ${w} appeared #${w}`);
      const fol = await text(a, `followers ${w}`, { audience: "followers" });
      const priv = await text(a, `private ${w}`, { audience: "private" });
      await follow(f, a);
      const ids = async (c: Client, q = w) =>
        (await search(c, { q, type: "posts" })).posts.map((p) => p.id);
      expect(await ids(anon())).toEqual([pub.id]);
      expect((await ids(b.client)).sort()).toEqual([pub.id]);
      expect((await ids(f.client)).sort()).toEqual([pub.id, fol.id].sort());
      expect((await ids(a.client)).sort()).toEqual([pub.id, fol.id, priv.id].sort());
      expect(await ids(anon(), `#${w}`)).toEqual([pub.id]);
      await block(a, b);
      expect(await ids(b.client)).toEqual([]);
      const r = await search(anon(), { q: w, type: "all" });
      expect(r.tags.map((t) => t.tag)).toContain(w);
    });

    it("pages post results and says when there are more", async () => {
      const a = await makePerson(ctx);
      const w = `pager${uniq()}`;
      for (let i = 0; i < 5; i++) await text(a, `${w} number ${i}`);
      const p1 = await search(anon(), { q: w, type: "posts", limit: 2 });
      const p2 = await search(anon(), { q: w, type: "posts", limit: 2, offset: 2 });
      const p3 = await search(anon(), { q: w, type: "posts", limit: 2, offset: 4 });
      expect([p1.hasMore, p2.hasMore, p3.hasMore]).toEqual([true, true, false]);
      const seen = [...p1.posts, ...p2.posts, ...p3.posts].map((p) => p.id);
      expect(new Set(seen).size).toBe(5);
    });

    it("tag search counts only what anyone could see", async () => {
      const a = await makePerson(ctx);
      const t = `cnt${uniq()}`;
      await text(a, `one #${t}`);
      await text(a, `two #${t}`);
      await text(a, `hidden #${t}`, { audience: "private" });
      const r = await search(anon(), { q: `#${t.slice(0, 6)}`, type: "tags" });
      expect(r.tags.find((x) => x.tag === t)).toMatchObject({ posts: 2, people: 1 });
    });
  });

  describe("discover feed", () => {
    it("works for a brand-new person with no interests or follows, and invents nothing", async () => {
      const author = await makePerson(ctx);
      const p = await text(author, `real post ${uniq()}`);
      const fresh = await makePerson(ctx);
      const page = await discover(fresh.client);
      expect(page.coldStart).toBe(true);
      expect(page.items.map((i) => i.post.id)).toContain(p.id);
      // everything shown is a real, public post by someone else
      expect(page.items.every((i) => i.post.author.username !== fresh.username)).toBe(true);
      const anonPage = await discover(anon());
      expect(anonPage.coldStart).toBe(true);
      expect(anonPage.items.map((i) => i.post.id)).toContain(p.id);
    });

    it("never shows own posts, followed authors, restricted posts or blocked authors", async () => {
      const me = await makePerson(ctx);
      const followed = await makePerson(ctx);
      const stranger = await makePerson(ctx);
      const blocked = await makePerson(ctx);
      await follow(me, followed);
      await block(me, blocked);
      const mine = await text(me, "mine");
      const fp = await text(followed, "from someone I follow");
      const open = await text(stranger, `open ${uniq()}`);
      const fol = await text(stranger, "followers only", { audience: "followers" });
      const priv = await text(stranger, "private", { audience: "private" });
      const bp = await text(blocked, "from a blocked person");
      const ids = (await discover(me.client, { limit: 30 })).items.map((i) => i.post.id);
      expect(ids).toContain(open.id);
      for (const x of [mine, fp, fol, priv, bp]) expect(ids).not.toContain(x.id);
      expect((await discover(me.client, { limit: 30 })).coldStart).toBe(false);
    });

    it("ranks by interest: a topic match beats a slightly newer post without one, and says why", async () => {
      const me = await makePerson(ctx);
      await setupProfile(me, { interests: ["music"] });
      const a = await makePerson(ctx);
      const b = await makePerson(ctx);
      const tagged = await text(a, `tuning my guitar #music ${uniq()}`);
      await ctx.db.execute(
        sql`update posts set published_at = now() - interval '5 hours' where id = ${tagged.id}`,
      );
      const plain = await text(b, `lunch ${uniq()}`);
      const items = (await discover(me.client, { limit: 30 })).items;
      const iT = items.findIndex((i) => i.post.id === tagged.id);
      const iP = items.findIndex((i) => i.post.id === plain.id);
      expect(iT).toBeGreaterThanOrEqual(0);
      expect(iT).toBeLessThan(iP);
      expect(items[iT]?.reasons).toContainEqual({ code: "topic", items: ["music"] });
    });

    it("lifts live conversations and labels them", async () => {
      const me = await makePerson(ctx);
      const a = await makePerson(ctx);
      const [x, y, z] = [await makePerson(ctx), await makePerson(ctx), await makePerson(ctx)];
      const busy = await text(a, `busy ${uniq()}`);
      for (const [p, n] of [
        [x, 1],
        [y, 2],
        [z, 3],
      ] as const)
        await reply(p, busy.id, `reply ${n}`);
      const item = (await discover(me.client, { limit: 30 })).items.find(
        (i) => i.post.id === busy.id,
      );
      expect(item?.reasons).toContainEqual({ code: "conversation", people: 3 });
    });

    it("pages without duplicates and rejects bad cursors", async () => {
      const a = await makePerson(ctx);
      for (let i = 0; i < 6; i++) await text(a, `page filler ${uniq()}`);
      const me = await makePerson(ctx);
      const seen: string[] = [];
      let cursor: string | null = null;
      for (let i = 0; i < 40; i++) {
        const page: DiscoverPage = await discover(me.client, {
          limit: 3,
          ...(cursor ? { cursor } : {}),
        });
        seen.push(...page.items.map((x) => x.post.id));
        cursor = page.nextCursor;
        if (!cursor) break;
      }
      expect(seen.length).toBeGreaterThanOrEqual(6);
      expect(new Set(seen).size).toBe(seen.length);
      expect((await me.client.get("/v1/discover/feed?cursor=garbage")).statusCode).toBe(400);
      const future = Buffer.from(
        JSON.stringify({ asOf: "2999-01-01T00:00:00Z", offset: 0 }),
      ).toString("base64url");
      expect((await me.client.get(`/v1/discover/feed?cursor=${future}`)).statusCode).toBe(400);
      expect((await me.client.get("/v1/discover/feed?mode=magic")).statusCode).toBe(400);
    });

    it("a cached ranking never reveals a post that has since become private", async () => {
      const a = await makePerson(ctx);
      for (let i = 0; i < 4; i++) await text(a, `cache probe ${uniq()}`);
      const me = await makePerson(ctx);
      const first = await discover(me.client, { limit: 1 });
      const second = await discover(me.client, { limit: 1, cursor: first.nextCursor as string });
      const target = second.items[0]?.post;
      expect(target).toBeTruthy();
      const owner = (
        await ctx.db.execute<{ handle: string }>(
          sql`select p.handle from posts x join profiles p on p.user_id = x.author_id where x.id = ${target?.id}`,
        )
      ).rows[0];
      expect(owner).toBeTruthy();
      await ctx.db.execute(sql`update posts set audience = 'private' where id = ${target?.id}`);
      const again = await discover(me.client, { limit: 1, cursor: first.nextCursor as string });
      expect(again.items.map((i) => i.post.id)).not.toContain(target?.id);
    });

    it("filters by kind", async () => {
      const a = await makePerson(ctx);
      const me = await makePerson(ctx);
      const v = await voice(a, `kind ${uniq()}`);
      const t = await text(a, `kind text ${uniq()}`);
      const voiceOnly = (await discover(me.client, { kind: "voice", limit: 30 })).items.map(
        (i) => i.post.id,
      );
      expect(voiceOnly).toContain(v.id);
      expect(voiceOnly).not.toContain(t.id);
    });

    it("popular is the same ranking for everyone and credits real conversation", async () => {
      const a = await makePerson(ctx);
      const [x, y] = [await makePerson(ctx), await makePerson(ctx)];
      const hot = await text(a, `hot ${uniq()}`);
      await reply(x, hot.id, "one");
      await reply(y, hot.id, "two");
      const viewer1 = await makePerson(ctx);
      const viewer2 = await makePerson(ctx);
      const p1 = (await discover(viewer1.client, { mode: "popular", limit: 30 })).items;
      const p2 = (await discover(viewer2.client, { mode: "popular", limit: 30 })).items;
      expect(p1.map((i) => i.post.id)).toEqual(p2.map((i) => i.post.id));
      const item = p1.find((i) => i.post.id === hot.id);
      expect(item?.reasons).toContainEqual({ code: "popular" });
    });
  });

  describe("topics and creators", () => {
    it("trending topics need more than one person, and never include restricted posts", async () => {
      const [a, b, c] = [await makePerson(ctx), await makePerson(ctx), await makePerson(ctx)];
      const shared = `trend${uniq()}`;
      const solo = `solo${uniq()}`;
      await text(a, `x #${shared}`);
      await text(b, `y #${shared}`);
      await text(c, `z #${solo}`, { audience: "private" });
      ctx.app.discover.clearCaches();
      const r = await anon().get("/v1/discover/topics");
      expect(r.statusCode).toBe(200);
      expect(r.headers["cache-control"]).toContain("public");
      const topics = r.json() as TopicsDto;
      expect(topics.interests.length).toBeGreaterThan(10);
      expect(topics.trending.map((t) => t.tag)).not.toContain(solo);
      expect(topics.trending.find((t) => t.tag === shared)).toMatchObject({ posts: 2, people: 2 });
    });

    it("suggests new voices to others, not to themselves, and respects discovery settings", async () => {
      const newbie = await makePerson(ctx);
      const hidden = await makePerson(ctx, { prefs: { discoveryVisibility: "hidden" } });
      const followed = await makePerson(ctx);
      await text(newbie, `hello world ${uniq()}`);
      await text(hidden, `hello hidden ${uniq()}`);
      await text(followed, `hello followed ${uniq()}`);
      const me = await makePerson(ctx);
      await follow(me, followed);
      ctx.app.discover.clearCaches();
      const r = await me.client.get("/v1/discover/creators");
      expect(r.statusCode).toBe(200);
      const names = (r.json().items as { person: { username: string }; reasons: string[] }[]).map(
        (i) => i.person.username,
      );
      expect(names).toContain(newbie.username);
      expect(names).not.toContain(hidden.username);
      expect(names).not.toContain(followed.username);
      const self = (await newbie.client.get("/v1/discover/creators")).json().items as {
        person: { username: string };
      }[];
      expect(self.map((i) => i.person.username)).not.toContain(newbie.username);
      const mine = (r.json().items as { person: { username: string }; reasons: string[] }[]).find(
        (i) => i.person.username === newbie.username,
      );
      expect(mine?.reasons).toContain("new_voice");
    });
  });

  describe("analytics", () => {
    const ev = (p: Person | null, events: unknown[], headers: Record<string, string> = {}) =>
      (p?.client ?? anon()).req("POST", "/v1/events", { body: { events }, headers });
    const stats = async (id: string) =>
      (
        await ctx.db.execute<{ i: number; p: number; c: number }>(
          sql`select coalesce(sum(impressions),0)::int i, coalesce(sum(plays),0)::int p, coalesce(sum(completions),0)::int c from post_stats_daily where post_id = ${id}`,
        )
      ).rows[0];

    it("counts impressions, plays and completions once per person and day", async () => {
      const a = await makePerson(ctx);
      const l = await makePerson(ctx);
      const v = await voice(a, "listen");
      const batch = [
        { type: "impression", postId: v.id },
        { type: "impression", postId: v.id },
        { type: "play", postId: v.id },
        { type: "play", postId: v.id },
        { type: "complete", postId: v.id },
      ];
      const r = await ev(l, batch);
      expect(r.statusCode).toBe(202);
      expect(r.json().accepted).toBe(3);
      expect(await stats(v.id)).toEqual({ i: 1, p: 1, c: 1 });
      await ev(l, batch);
      expect(await stats(v.id)).toEqual({ i: 1, p: 1, c: 1 });
      const other = await makePerson(ctx);
      await ev(other, [{ type: "play", postId: v.id }]);
      expect(await stats(v.id)).toEqual({ i: 1, p: 2, c: 1 });
    });

    it("ignores completion without a play, text plays, own posts and posts you cannot see", async () => {
      const a = await makePerson(ctx);
      const l = await makePerson(ctx);
      const v = await voice(a);
      const t = await text(a, "plain");
      const priv = await text(a, "private", { audience: "private" });
      await ev(l, [{ type: "complete", postId: v.id }]);
      await ev(l, [{ type: "play", postId: t.id }]);
      await ev(l, [{ type: "impression", postId: priv.id }]);
      await ev(a, [
        { type: "impression", postId: v.id },
        { type: "play", postId: v.id },
      ]);
      expect(await stats(v.id)).toEqual({ i: 0, p: 0, c: 0 });
      expect(await stats(t.id)).toEqual({ i: 0, p: 0, c: 0 });
      expect(await stats(priv.id)).toEqual({ i: 0, p: 0, c: 0 });
      await ev(l, [{ type: "impression", postId: t.id }]);
      expect((await stats(t.id))?.i).toBe(1);
    });

    it("needs a signed-in, verified person and a valid batch", async () => {
      const a = await makePerson(ctx);
      const v = await text(a, "x");
      expect((await ev(null, [{ type: "visit" }])).statusCode).toBe(401);
      expect((await ev(a, [])).statusCode).toBe(400);
      expect((await ev(a, [{ type: "play", postId: "nope" }])).statusCode).toBe(400);
      expect((await ev(a, Array(51).fill({ type: "visit" }))).statusCode).toBe(400);
      expect(v.id).toBeTruthy();
    });

    it("records nothing when the person opted out or the browser sends a privacy signal", async () => {
      const a = await makePerson(ctx);
      const v = await voice(a);
      const l = await makePerson(ctx);
      const gpc = await ev(l, [{ type: "impression", postId: v.id }], { "sec-gpc": "1" });
      expect(gpc.json()).toEqual({ accepted: 0, skipped: "browser_signal" });
      const dnt = await ev(l, [{ type: "impression", postId: v.id }], { dnt: "1" });
      expect(dnt.json().skipped).toBe("browser_signal");
      expect(
        (await l.client.patch("/v1/me/preferences", { analyticsOptOut: true })).statusCode,
      ).toBe(200);
      const off = await ev(l, [{ type: "impression", postId: v.id }, { type: "visit" }]);
      expect(off.json()).toEqual({ accepted: 0, skipped: "opted_out" });
      expect(await stats(v.id)).toEqual({ i: 0, p: 0, c: 0 });
      expect((await l.client.get("/v1/me/preferences")).json().preferences.analyticsOptOut).toBe(
        true,
      );
      const rows = await ctx.db.execute(
        sql`select 1 from activity_days where user_id = ${l.userId}`,
      );
      expect(rows.rows).toHaveLength(0);
    });

    it("stores no identity beside the counters", async () => {
      const cols = await ctx.db.execute<{ table_name: string; column_name: string }>(sql`
        select table_name, column_name from information_schema.columns
        where table_name in ('post_stats_daily', 'profile_visits_daily')`);
      const names = cols.rows.map((c) => `${c.table_name}.${c.column_name}`);
      expect(names.filter((n) => /ip|agent|device|session|visitor|viewer/.test(n))).toEqual([]);
    });

    it("shows authors counts about their own posts only", async () => {
      const a = await makePerson(ctx);
      const l = await makePerson(ctx);
      const v = await voice(a, "mine");
      await ev(l, [
        { type: "impression", postId: v.id },
        { type: "play", postId: v.id },
      ]);
      await reply(l, v.id, "nice");
      await l.client.put(`/v1/posts/${v.id}/reaction`, { kind: "love" });
      const r = await a.client.get("/v1/me/insights?days=7");
      expect(r.statusCode).toBe(200);
      const ins = r.json().posts.find((p: { postId: string }) => p.postId === v.id);
      expect(ins).toMatchObject({
        impressions: 1,
        plays: 1,
        completions: 0,
        replies: 1,
        reactions: 1,
        completionRate: null,
      });
      expect(JSON.stringify(r.json())).not.toContain(l.username);
      expect(
        (await l.client.get("/v1/me/insights"))
          .json()
          .posts.map((p: { postId: string }) => p.postId),
      ).not.toContain(v.id);
      expect((await anon().get("/v1/me/insights")).statusCode).toBe(401);
      expect((await a.client.get("/v1/me/insights?days=1000")).statusCode).toBe(400);
    });

    it("counts profile visits once per visitor and day, and tells only the owner", async () => {
      const owner = await makePerson(ctx);
      const v1 = await makePerson(ctx);
      const v2 = await makePerson(ctx);
      const visit = { type: "profile_visit", username: owner.username };
      await ev(v1, [visit, visit]);
      await ev(v1, [visit]);
      await ev(v2, [visit]);
      await ev(owner, [visit]); // yourself: not counted
      expect((await owner.client.get("/v1/me/insights")).json().profileVisits).toBe(2);
      expect((await v1.client.get("/v1/me/insights")).json().profileVisits).toBe(0);
    });

    it("measures return visits: first day is not a return, a later day is", async () => {
      const p = await makePerson(ctx);
      expect((await ev(p, [{ type: "visit" }])).json().accepted).toBe(1);
      expect((await ev(p, [{ type: "visit" }])).json().accepted).toBe(0);
      const first = await ctx.db.execute<{ returning: boolean }>(
        sql`select "returning" from activity_days where user_id = ${p.userId}`,
      );
      expect(first.rows[0]?.returning).toBe(false);
      await ctx.db.execute(
        sql`update activity_days set day = current_date - 3 where user_id = ${p.userId}`,
      );
      await ev(p, [{ type: "visit" }]);
      const rows = await ctx.db.execute<{ returning: boolean }>(
        sql`select "returning" from activity_days where user_id = ${p.userId} and day = current_date`,
      );
      expect(rows.rows[0]?.returning).toBe(true);
    });

    it("purges de-duplication rows after two days and aggregates product metrics", async () => {
      const a = await makePerson(ctx);
      const l = await makePerson(ctx);
      const v = await voice(a);
      await ev(l, [
        { type: "impression", postId: v.id },
        { type: "play", postId: v.id },
      ]);
      await ctx.db.execute(
        sql`update event_seen set day = current_date - 3 where user_id = ${l.userId}`,
      );
      const n = await ctx.app.analytics.purge();
      expect(n).toBeGreaterThanOrEqual(2);
      const left = await ctx.db.execute(sql`select 1 from event_seen where user_id = ${l.userId}`);
      expect(left.rows).toHaveLength(0);
      const m = await ctx.app.analytics.metrics(7);
      expect(m.impressions).toBeGreaterThanOrEqual(1);
      expect(m.plays).toBeGreaterThanOrEqual(1);
      for (const k of ["user_id", "email", "ip", "username"])
        expect(Object.keys(m)).not.toContain(k);
    });
  });
});
