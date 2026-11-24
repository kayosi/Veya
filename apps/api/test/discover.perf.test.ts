import type { PostDto } from "@veya/shared";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client, type Ctx, makePerson, type Person } from "./client";
import { createTestContext, TEST_DATABASE_URL } from "./helpers";
import { seedPeople, setupProfile } from "./meet-helpers";

const d = TEST_DATABASE_URL ? describe : describe.skip;
const USERS = 3_000;
const POSTS = 60_000;
const REPLIES = 30_000;

/**
 * Query performance at a realistic size, measured through the real HTTP layer (inject), and the query
 * plans checked for the indexes that matter. The ceilings are generous so a slow machine does not flake;
 * the logged numbers are the real result (see docs/discovery.md).
 */
d("DISCOVER: performance and query plans", () => {
  let ctx: Ctx;
  let viewer: Person;
  const anon = () => new Client(ctx.app);

  beforeAll(async () => {
    ctx = await createTestContext();
    viewer = await makePerson(ctx);
    await setupProfile(viewer, { interests: ["music", "travel", "food", "film"] });
    await seedPeople(ctx, USERS, "pf");
    const t0 = performance.now();
    const steps = [
      sql`create table perf_seed_users as
        select user_id, row_number() over (order by user_id) as rn from profiles where handle like 'pf%'`,
      sql`insert into posts (id, author_id, kind, body, audience, status, voice_key, voice_seconds, voice_kind, client_id, published_at)
      select gen_random_uuid(), u.user_id,
        case when g % 5 = 0 then 'voice' else 'text' end,
        'Seed post ' || g || ' about ' || (array['music','travel','cooking','football','books','film','hiking'])[1 + g % 7]
          || case when g % 3 = 0 then ' #' || (array['music','travel','food','film','books','sport'])[1 + g % 6] else '' end,
        case when g % 20 = 0 then 'followers' else 'public' end,
        'published',
        case when g % 5 = 0 then 'k/' || g else null end,
        case when g % 5 = 0 then 8 else null end,
        case when g % 5 = 0 then (case when g % 10 = 0 then 'musical' else 'natural' end) else null end,
        gen_random_uuid(),
        now() - (random() * interval '14 days')
      from generate_series(1, ${POSTS}) g join perf_seed_users u on u.rn = 1 + (g % ${USERS})`,
      sql`create table perf_roots as select id, author_id, published_at, row_number() over (order by id) as rn from posts where parent_id is null and body like 'Seed post%'`,
      sql`insert into post_tags (post_id, tag)
        select id, lower(m[1]) from posts, regexp_matches(body, '#([a-z]+)') m where body like 'Seed post%#%' on conflict do nothing`,
      sql`insert into posts (id, author_id, parent_id, kind, body, status, published_at)
      select gen_random_uuid(), u.user_id, r.id, 'text', 'reply ' || g, 'published', r.published_at + interval '1 hour'
      from generate_series(1, ${REPLIES}) g
        join perf_seed_users u on u.rn = 1 + ((g * 7) % ${USERS})
        join perf_roots r on r.rn = 1 + ((g * 3) % ${POSTS}) and r.author_id <> u.user_id`,
      sql`insert into post_reactions (post_id, user_id, kind)
        select p.id, u.user_id, 'like' from posts p join perf_seed_users u on u.rn = 1 + ((hashtext(p.id::text) & 2147483647) % ${USERS})
        where p.parent_id is null and p.author_id <> u.user_id and random() < 0.4 on conflict do nothing`,
      sql`insert into post_stats_daily (post_id, day, impressions, plays, completions)
        select id, current_date, 50, 20, 12 from posts where kind = 'voice' and random() < 0.5`,
      sql`insert into follows (follower_id, followee_id, status)
        select a.user_id, b.user_id, 'active' from perf_seed_users a join perf_seed_users b on b.rn = 1 + ((a.rn * 13 + 1) % ${USERS}) where a.user_id <> b.user_id on conflict do nothing`,
      sql`insert into follows (follower_id, followee_id, status)
        select ${viewer.userId}, user_id, 'active' from perf_seed_users where rn <= 30 on conflict do nothing`,
      sql`analyze`,
    ];
    await ctx.db.execute(sql`drop table if exists perf_seed_users, perf_roots`);
    for (const st of steps) await ctx.db.execute(st);
    console.log(
      `seeded ${USERS} users, ${POSTS} posts, ~${REPLIES} replies in ${Math.round(performance.now() - t0)} ms`,
    );
  }, 300_000);
  afterAll(async () => {
    await ctx.db.execute(sql`drop table if exists perf_seed_users, perf_roots`);
    await ctx.close();
  });

  const p = (a: number[], q: number) =>
    [...a].sort((x, y) => x - y)[Math.floor(a.length * q)] as number;
  async function measure(name: string, n: number, run: (i: number) => Promise<unknown>) {
    const t: number[] = [];
    for (let i = 0; i < n; i++) {
      const t0 = performance.now();
      await run(i);
      t.push(performance.now() - t0);
    }
    console.log(
      `${name}: p50 ${Math.round(p(t, 0.5))} ms, max ${Math.round(Math.max(...t))} ms (n=${n})`,
    );
    return p(t, 0.5);
  }
  const get = async (c: Client, url: string) => {
    const r = await c.get(url);
    expect(r.statusCode, r.body).toBe(200);
    return r.json();
  };

  it("For you: cold computation, then cached pages", async () => {
    let first: { items: unknown[]; nextCursor: string } | null = null;
    const cold = await measure("discover feed, first page (ranking computed)", 6, async (i) => {
      // a new person each time defeats the cache; the interests are the same
      const v = i === 0 ? viewer : await makePerson(ctx);
      if (i > 0) await setupProfile(v, { interests: ["music", "travel"] });
      const t = await get(v.client, "/v1/discover/feed?limit=15");
      if (i === 0) first = t;
      expect(t.items.length).toBe(15);
    });
    expect(cold).toBeLessThan(2000);
    const cursor = (first as unknown as { nextCursor: string }).nextCursor;
    const warm = await measure("discover feed, next page (cached ranking)", 12, async () => {
      const t = await get(viewer.client, `/v1/discover/feed?limit=15&cursor=${cursor}`);
      expect(t.items.length).toBe(15);
    });
    expect(warm).toBeLessThan(600);
  }, 240_000);

  it("popular, topics, creators", async () => {
    expect(
      await measure("popular feed (computed)", 5, async (i) =>
        get(
          await makePerson(ctx).then((x) => x.client),
          `/v1/discover/feed?mode=popular&kind=${i % 2 ? "voice" : "all"}`,
        ),
      ),
    ).toBeLessThan(2500);
    expect(
      await measure("creators", 5, () => get(viewer.client, "/v1/discover/creators")),
    ).toBeLessThan(2500);
    await measure("topics (first, computed)", 1, () => get(anon(), "/v1/discover/topics"));
    expect(
      await measure("topics (cached)", 10, () => get(anon(), "/v1/discover/topics")),
    ).toBeLessThan(100);
  }, 240_000);

  it("search: people, tags, posts", async () => {
    expect(
      await measure("search people (prefix)", 10, (i) =>
        get(viewer.client, `/v1/search?q=pf${1000 + i}&type=people`),
      ),
    ).toBeLessThan(500);
    expect(
      await measure("search people (name word)", 10, () =>
        get(viewer.client, "/v1/search?q=seed&type=people"),
      ),
    ).toBeLessThan(800);
    expect(
      await measure("search tags", 10, () => get(anon(), "/v1/search?q=mus&type=tags")),
    ).toBeLessThan(800);
    expect(
      await measure("search posts (full text)", 10, (i) =>
        get(viewer.client, `/v1/search?q=${["music", "travel", "cooking"][i % 3]}&type=posts`),
      ),
    ).toBeLessThan(1000);
    expect(
      await measure("search all", 10, () => get(viewer.client, "/v1/search?q=music")),
    ).toBeLessThan(1500);
  }, 240_000);

  it("hashtag and kind filters on the latest feed", async () => {
    expect(
      await measure("feed ?tag=music", 10, async () => {
        const r = (await get(viewer.client, "/v1/posts?scope=latest&tag=music")).posts as PostDto[];
        expect(r.length).toBeGreaterThan(0);
      }),
    ).toBeLessThan(800);
    expect(
      await measure("feed ?kind=musical", 10, () =>
        get(viewer.client, "/v1/posts?scope=latest&kind=musical"),
      ),
    ).toBeLessThan(800);
  }, 120_000);

  it("analytics events are cheap", async () => {
    const ids = (
      await ctx.db.execute<{ id: string }>(
        sql`select id from posts where kind = 'voice' and parent_id is null and audience = 'public' limit 40`,
      )
    ).rows.map((r) => r.id);
    expect(
      await measure("events batch of 40 impressions", 8, async (i) => {
        const v = await makePerson(ctx);
        const r = await v.client.req("POST", "/v1/events", {
          body: { events: ids.map((postId) => ({ type: "impression", postId })) },
        });
        expect(r.statusCode).toBe(202);
        expect(r.json().accepted).toBe(40);
        void i;
      }),
    ).toBeLessThan(1500);
  }, 120_000);

  it("the plans use the intended indexes", async () => {
    const plan = async (q: ReturnType<typeof sql>) =>
      (await ctx.db.execute<{ "QUERY PLAN": string }>(sql`explain ${q}`)).rows
        .map((r) => r["QUERY PLAN"])
        .join("\n");
    const fts = await plan(
      sql`select id from posts where parent_id is null and status = 'published' and to_tsvector('simple', coalesce(body, '')) @@ websearch_to_tsquery('simple', 'quokka')`,
    );
    expect(fts).toContain("posts_fts_idx");
    const handle = await plan(sql`select user_id from profiles where handle like 'pf12%'`);
    expect(handle).toMatch(/profiles_handle_prefix_idx/);
    const tag = await plan(sql`select post_id from post_tags where tag = 'zzrare'`);
    expect(tag).toContain("post_tags_tag_idx");
    const recent = await plan(
      sql`select id from posts where parent_id is null and status = 'published' and audience = 'public' order by published_at desc limit 400`,
    );
    expect(recent).toContain("posts_discover_idx");
  });
});
