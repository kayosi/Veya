import type {
  CreatorsPage,
  DiscoverPage,
  FeedKind,
  FeedReason,
  InterestTopic,
  PersonCard,
  SearchResult,
  TopicDto,
  TopicsDto,
} from "@veya/shared";
import { type SQL, sql } from "drizzle-orm";
import type { AppContext } from "../../lib/context";
import { AppError } from "../../lib/errors";
import { pgArray } from "../../lib/sql";
import { POST_JOINS, visibleSql } from "../express/access";
import type { ExpressService } from "../express/service";
import { cardsFor } from "../talk/core";
import { diversify, type Features, type Scored, scorePost } from "./ranking";

const CANDIDATES = 400;
const WINDOW_DAYS = 14;
const CACHE_TTL_MS = 5 * 60_000;
const CACHE_MAX = 500;
const SEARCH_CAP = 120;
const FIRST_PAGE_REUSE_MS = 30_000;

type Ranked = { id: string; reasons: FeedReason[] }[];

const kindSql = (kind: FeedKind): SQL =>
  kind === "voice"
    ? sql`and x.kind = 'voice' and x.voice_kind = 'natural'`
    : kind === "musical"
      ? sql`and x.kind = 'voice' and x.voice_kind = 'musical'`
      : kind === "text" || kind === "video"
        ? sql`and x.kind = ${kind}`
        : sql``;

/** Interest slugs as the hashtags people would write: "language-learning" → languagelearning, language_learning. */
export const tagVariants = (slug: string): string[] => [
  ...new Set([slug.replace(/-/g, ""), slug.replace(/-/g, "_"), slug]),
];

const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

function encodeCursor(c: { asOf: string; offset: number }): string {
  return Buffer.from(JSON.stringify(c)).toString("base64url");
}
function decodeCursor(c: string | undefined): { asOf: string; offset: number } | null {
  if (!c) return null;
  try {
    const v = JSON.parse(Buffer.from(c, "base64url").toString("utf8")) as {
      asOf?: unknown;
      offset?: unknown;
    };
    if (
      typeof v.asOf === "string" &&
      !Number.isNaN(Date.parse(v.asOf)) &&
      Date.parse(v.asOf) <= Date.now() + 60_000 &&
      Number.isInteger(v.offset) &&
      (v.offset as number) >= 0 &&
      (v.offset as number) <= 400
    )
      return { asOf: v.asOf, offset: v.offset as number };
  } catch {
    /* fall through */
  }
  throw new AppError("VALIDATION_ERROR", "That page link is no longer valid.");
}

export function createDiscoverService(ctx: AppContext, posts: ExpressService) {
  const { db } = ctx;

  // ── Small in-memory caches (single instance; see ADR 0008) ────────────────
  // Rankings are cached as IDs only. Every page is re-checked against the visibility rule when it is
  // loaded, so a cache can delay a ranking change but never reveal a post that is no longer visible.
  const rankCache = new Map<string, { at: number; ranked: Ranked; cold: boolean }>();
  const shared = new Map<string, { at: number; value: unknown }>();
  const latest = new Map<string, { asOf: string; at: number }>();
  function remember<T>(key: string, ttl: number, make: () => Promise<T>): Promise<T> {
    const hit = shared.get(key);
    if (hit && Date.now() - hit.at < ttl) return Promise.resolve(hit.value as T);
    return make().then((value) => {
      shared.set(key, { at: Date.now(), value });
      if (shared.size > 200) shared.delete(shared.keys().next().value as string);
      return value;
    });
  }

  async function viewerSignals(viewer: string | null) {
    if (!viewer) return { slugs: [] as string[], tags: [] as string[], follows: 0 };
    const r = await db.execute<{ slugs: string[]; follows: number }>(sql`
      select coalesce((select array_agg(i.slug) from user_interests ui join interests i on i.id = ui.interest_id
                       where ui.user_id = ${viewer}), '{}') as slugs,
             (select count(*)::int from follows where follower_id = ${viewer} and status = 'active') as follows`);
    const slugs = r.rows[0]?.slugs ?? [];
    return { slugs, tags: slugs.flatMap(tagVariants), follows: r.rows[0]?.follows ?? 0 };
  }

  async function candidates(
    viewer: string | null,
    mode: "foryou" | "popular",
    kind: FeedKind,
    asOf: string,
    tags: string[],
  ): Promise<Features[]> {
    // For you is about discovering: people you already follow live in the Following feed.
    const notFollowed =
      mode === "foryou" && viewer
        ? sql`and not exists(select 1 from follows f0 where f0.follower_id = ${viewer} and f0.followee_id = x.author_id and f0.status = 'active')`
        : sql``;
    const notMe = viewer
      ? sql`and x.author_id <> ${viewer}
            and not exists(select 1 from user_mutes um where um.user_id = ${viewer} and um.muted_id = x.author_id)`
      : sql``;
    const res = await db.execute<{
      id: string;
      author_id: string;
      kind: string;
      voice_kind: string | null;
      age_hours: number;
      topic_matches: string[];
      shared_interests: string[];
      friends_follow: number;
      author_followers: number;
      author_posts: number;
      repliers: number;
      recent_repliers: number;
      reactions: number;
      reposts: number;
      plays: number;
      completions: number;
      challenge: boolean;
    }>(sql`
      with c as (
        select x.id, x.author_id, x.kind, x.voice_kind, x.challenge, x.published_at
        from posts x ${POST_JOINS}
        where x.parent_id is null and x.status = 'published' and x.audience = 'public'
          and x.published_at <= ${asOf}::timestamptz
          and x.published_at > ${asOf}::timestamptz - make_interval(days => ${WINDOW_DAYS}::int)
          ${notMe} ${notFollowed} ${kindSql(kind)}
          and ${visibleSql(viewer)}
        order by x.published_at desc, x.id desc
        limit ${CANDIDATES})
      select c.id, c.author_id, c.kind, c.voice_kind, c.challenge,
        extract(epoch from (${asOf}::timestamptz - c.published_at)) / 3600.0 as age_hours,
        coalesce(array(select pt.tag from post_tags pt where pt.post_id = c.id and pt.tag = any(${pgArray(tags, "text")})), '{}') as topic_matches,
        ${
          viewer
            ? sql`coalesce(array(select i.label from user_interests u1
                  join user_interests u2 on u2.interest_id = u1.interest_id and u2.user_id = c.author_id
                  join interests i on i.id = u1.interest_id where u1.user_id = ${viewer}), '{}')`
            : sql`'{}'::text[]`
        } as shared_interests,
        ${
          viewer
            ? sql`(select count(*)::int from follows f1 join follows f2 on f2.follower_id = f1.followee_id
                  where f1.follower_id = ${viewer} and f1.status = 'active' and f2.followee_id = c.author_id and f2.status = 'active')`
            : sql`0`
        } as friends_follow,
        (select count(*)::int from follows f where f.followee_id = c.author_id and f.status = 'active') as author_followers,
        (select count(*)::int from (select 1 from posts p where p.author_id = c.author_id and p.parent_id is null
            and p.status = 'published' limit 10) q) as author_posts,
        (select count(distinct r.author_id)::int from posts r where r.parent_id = c.id and r.status = 'published'
            and r.author_id <> c.author_id and r.published_at <= ${asOf}::timestamptz) as repliers,
        (select count(distinct r.author_id)::int from posts r where r.parent_id = c.id and r.status = 'published'
            and r.author_id <> c.author_id and r.published_at <= ${asOf}::timestamptz
            and r.published_at > ${asOf}::timestamptz - interval '3 days') as recent_repliers,
        (select count(*)::int from post_reactions pr where pr.post_id = c.id and pr.user_id <> c.author_id) as reactions,
        (select count(*)::int from reposts rp where rp.post_id = c.id) as reposts,
        coalesce((select sum(s.plays)::int from post_stats_daily s where s.post_id = c.id), 0) as plays,
        coalesce((select sum(s.completions)::int from post_stats_daily s where s.post_id = c.id), 0) as completions
      from c`);
    return res.rows.map((r) => ({
      id: r.id,
      authorId: r.author_id,
      shape: r.kind === "voice" ? `voice-${r.voice_kind}` : r.kind,
      ageHours: Number(r.age_hours),
      topicMatches: r.topic_matches,
      sharedInterests: r.shared_interests,
      friendsFollow: r.friends_follow,
      authorFollowers: r.author_followers,
      authorPosts: r.author_posts,
      repliers: r.repliers,
      recentRepliers: r.recent_repliers,
      reactions: r.reactions,
      reposts: r.reposts,
      plays: r.plays,
      completions: r.completions,
      challenge: r.challenge,
    }));
  }

  async function ranked(
    viewer: string | null,
    mode: "foryou" | "popular",
    kind: FeedKind,
    asOf: string,
  ) {
    const key = `${viewer ?? "anon"}|${mode}|${kind}|${asOf}`;
    const hit = rankCache.get(key);
    if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit;
    const sig =
      mode === "foryou" ? await viewerSignals(viewer) : { tags: [], follows: 0, slugs: [] };
    const feats = await candidates(viewer, mode, kind, asOf, sig.tags);
    const scored: Scored[] = feats
      .map((f) => scorePost(f, mode))
      .sort((a, b) => b.score - a.score || (a.f.id < b.f.id ? 1 : -1));
    const entry = {
      at: Date.now(),
      ranked: diversify(scored).map((s) => ({ id: s.f.id, reasons: s.reasons })),
      cold: mode === "foryou" && sig.slugs.length === 0 && sig.follows === 0,
    };
    rankCache.set(key, entry);
    if (rankCache.size > CACHE_MAX) rankCache.delete(rankCache.keys().next().value as string);
    return entry;
  }

  async function feed(
    viewer: string | null,
    q: { mode: "foryou" | "popular"; kind: FeedKind; cursor?: string; limit: number },
  ): Promise<DiscoverPage> {
    const cur = decodeCursor(q.cursor);
    // The ranking is computed "as of" one instant so paging stays stable while the feed is read. A first
    // page asked for again within 30 seconds reuses that instant (and the cached ranking).
    const first = `${viewer ?? "anon"}|${q.mode}|${q.kind}`;
    const recent = latest.get(first);
    const asOf =
      cur?.asOf ??
      (recent && Date.now() - recent.at < FIRST_PAGE_REUSE_MS
        ? recent.asOf
        : new Date().toISOString());
    if (!cur) {
      latest.set(first, { asOf, at: recent && recent.asOf === asOf ? recent.at : Date.now() });
      if (latest.size > CACHE_MAX) latest.delete(latest.keys().next().value as string);
    }
    const offset = cur?.offset ?? 0;
    const r = await ranked(viewer, q.mode, q.kind, asOf);
    const slice = r.ranked.slice(offset, offset + q.limit);
    const dtos = await posts.hydrate(
      viewer,
      slice.map((s) => s.id),
    );
    const why = new Map(slice.map((s) => [s.id, s.reasons]));
    const next = offset + q.limit;
    return {
      items: dtos.map((post) => ({ post, reasons: why.get(post.id) ?? [] })),
      nextCursor: next < r.ranked.length ? encodeCursor({ asOf, offset: next }) : null,
      coldStart: r.cold,
    };
  }

  // ── Topics ─────────────────────────────────────────────────────────────────
  /** Topics are computed for the public (signed-out) view, so they can never leak a restricted post. */
  async function topics(): Promise<TopicsDto> {
    return remember("topics", CACHE_TTL_MS, async () => {
      const t = await db.execute<{ tag: string; posts: number; people: number }>(sql`
        select pt.tag, count(*)::int as posts, count(distinct x.author_id)::int as people
        from post_tags pt join posts x on x.id = pt.post_id ${POST_JOINS}
        where x.parent_id is null and x.status = 'published' and x.audience = 'public'
          and x.published_at > now() - interval '7 days' and ${visibleSql(null)}
        group by pt.tag
        order by count(distinct x.author_id) desc, count(*) desc, pt.tag
        limit 12`);
      const i = await db.execute<{ slug: string; label: string; posts: number }>(sql`
        select i.slug, i.label,
          (select count(distinct x.id)::int from post_tags pt join posts x on x.id = pt.post_id ${POST_JOINS}
            where pt.tag = any(array[replace(i.slug, '-', ''), replace(i.slug, '-', '_'), i.slug])
              and x.parent_id is null and x.status = 'published' and x.audience = 'public' and ${visibleSql(null)}) as posts
        from interests i order by 3 desc, i.label limit 40`);
      return {
        trending: t.rows as TopicDto[],
        interests: i.rows as InterestTopic[],
      } satisfies TopicsDto;
    });
  }

  // ── New voices and emerging creators ─────────────────────────────────────
  type CreatorRow = {
    user_id: string;
    posts: number;
    replied: number;
    musical: boolean;
    total: number;
    followers: number;
  };
  /** Viewer-independent shortlist (public view only), recomputed at most every 5 minutes. */
  const creatorPool = () =>
    remember("creators", CACHE_TTL_MS, async () => {
      const r = await db.execute<CreatorRow>(sql`
        select a.author_id as user_id, a.posts, a.replied, a.musical, t.total, fl.followers
        from (
          select x.author_id, count(*)::int as posts, coalesce(sum(rc.n), 0)::int as replied,
                 bool_or(x.voice_kind = 'musical') as musical, max(x.published_at) as last_at
          from posts x ${POST_JOINS}
          left join (select r.parent_id, count(distinct r.author_id)::int as n
                     from posts r join posts o on o.id = r.parent_id
                     where r.parent_id is not null and r.status = 'published' and r.author_id <> o.author_id
                     group by r.parent_id) rc on rc.parent_id = x.id
          where x.parent_id is null and x.status = 'published' and x.audience = 'public'
            and x.published_at > now() - interval '30 days'
            and up.discovery_visibility = 'everyone' and up.profile_visibility = 'public'
            and ${visibleSql(null)}
          group by x.author_id) a
        join lateral (select count(*)::int as total from posts p
                      where p.author_id = a.author_id and p.parent_id is null and p.status = 'published') t on true
        join lateral (select count(*)::int as followers from follows f
                      where f.followee_id = a.author_id and f.status = 'active') fl on true
        where t.total <= 3 or (fl.followers < 50 and a.replied >= 1)
        order by a.replied desc, a.last_at desc
        limit 80`);
      return r.rows;
    });

  async function creators(viewer: string | null): Promise<CreatorsPage> {
    let pool = await creatorPool();
    if (viewer && pool.length) {
      // Per person: not you, not people you follow, nobody blocked either way.
      const ok = await db.execute<{ id: string }>(sql`
        select u as id from unnest(${pgArray(
          pool.map((c) => c.user_id),
          "uuid",
        )}) as u
        where u <> ${viewer}
          and not exists(select 1 from follows f where f.follower_id = ${viewer} and f.followee_id = u and f.status = 'active')
          and not exists(select 1 from blocks b where (b.blocker_id = ${viewer} and b.blocked_id = u) or (b.blocker_id = u and b.blocked_id = ${viewer}))`);
      const allowed = new Set(ok.rows.map((r) => r.id));
      pool = pool.filter((c) => allowed.has(c.user_id));
    }
    pool = pool.slice(0, 12);
    const cards = await cardsFor(
      db,
      pool.map((r) => r.user_id),
    );
    return {
      items: pool.flatMap((r) => {
        const c = cards.get(r.user_id);
        if (!c) return [];
        const reasons: ("new_voice" | "emerging" | "musical")[] = [
          r.total <= 3 ? "new_voice" : "emerging",
        ];
        if (r.musical) reasons.push("musical");
        return [
          {
            person: { username: c.username, displayName: c.displayName, avatarUrl: c.avatarUrl },
            posts: r.posts,
            followers: r.followers,
            reasons,
          },
        ];
      }),
    };
  }

  // ── Search ──────────────────────────────────────────────────────────────
  async function searchPeople(
    viewer: string | null,
    term: string,
    offset: number,
    limit: number,
  ): Promise<{ people: PersonCard[]; more: boolean }> {
    const q = term.toLowerCase().replace(/^@/, "");
    const like = escapeLike(q);
    const res = await db.execute<{ user_id: string }>(sql`
      select pr.user_id
      from profiles pr join users u on u.id = pr.user_id and u.status = 'active'
        join user_preferences up on up.user_id = pr.user_id
      where pr.onboarding_completed_at is not null
        and (pr.handle like ${`${like}%`} escape '\\'
             or lower(pr.display_name) like ${`${like}%`} escape '\\'
             or lower(pr.display_name) like ${`% ${like}%`} escape '\\')
        and (up.discovery_visibility = 'everyone' or pr.handle = ${q})
        and (up.profile_visibility = 'public'
             ${
               viewer
                 ? sql`or up.profile_visibility = 'members' or pr.user_id = ${viewer}
                  or (up.profile_visibility = 'followers' and exists(select 1 from follows f where f.follower_id = ${viewer}
                        and f.followee_id = pr.user_id and f.status = 'active'))`
                 : sql``
             })
        ${
          viewer
            ? sql`and pr.user_id <> ${viewer}
          and not exists(select 1 from blocks b where (b.blocker_id = ${viewer} and b.blocked_id = pr.user_id)
                                                   or (b.blocker_id = pr.user_id and b.blocked_id = ${viewer}))`
            : sql``
        }
      order by (pr.handle = ${q}) desc, (pr.handle like ${`${like}%`} escape '\\') desc, pr.handle
      offset ${offset} limit ${limit + 1}`);
    const ids = res.rows.map((r) => r.user_id);
    const cards = await cardsFor(db, ids.slice(0, limit));
    return {
      people: ids.slice(0, limit).flatMap((id) => {
        const c = cards.get(id);
        return c
          ? [{ username: c.username, displayName: c.displayName, avatarUrl: c.avatarUrl }]
          : [];
      }),
      more: ids.length > limit,
    };
  }

  async function searchTags(term: string, offset: number, limit: number) {
    const q = escapeLike(term.toLowerCase().replace(/^#/, ""));
    const res = await db.execute<{ tag: string; posts: number; people: number }>(sql`
      select pt.tag, count(*)::int as posts, count(distinct x.author_id)::int as people
      from post_tags pt join posts x on x.id = pt.post_id ${POST_JOINS}
      where pt.tag like ${`${q}%`} escape '\\' and x.parent_id is null and x.status = 'published'
        and x.audience = 'public' and ${visibleSql(null)}
      group by pt.tag order by count(distinct x.author_id) desc, count(*) desc, pt.tag
      offset ${offset} limit ${limit + 1}`);
    return { tags: res.rows.slice(0, limit) as TopicDto[], more: res.rows.length > limit };
  }

  async function searchPosts(viewer: string | null, term: string, offset: number, limit: number) {
    const q = term.replace(/^#/, "");
    const res = await db.execute<{ id: string }>(sql`
      select x.id
      from posts x ${POST_JOINS}
      where x.parent_id is null and x.status = 'published'
        and x.community_id is null
        and to_tsvector('simple', coalesce(x.body, '')) @@ websearch_to_tsquery('simple', ${q})
        and ${visibleSql(viewer)}
      order by ts_rank(to_tsvector('simple', coalesce(x.body, '')), websearch_to_tsquery('simple', ${q})) desc,
               x.published_at desc, x.id desc
      offset ${offset} limit ${limit + 1}`);
    const ids = res.rows.map((r) => r.id);
    return { posts: await posts.hydrate(viewer, ids.slice(0, limit)), more: ids.length > limit };
  }

  async function search(
    viewer: string | null,
    q: { q: string; type: "all" | "people" | "posts" | "tags"; offset: number; limit: number },
  ): Promise<SearchResult> {
    if (q.offset + q.limit > SEARCH_CAP)
      throw new AppError(
        "VALIDATION_ERROR",
        "Search shows up to 120 results. Try a more specific search.",
      );
    const all = q.type === "all";
    const lim = all ? Math.min(q.limit, 5) : q.limit;
    const off = all ? 0 : q.offset;
    const [people, tags, found] = await Promise.all([
      all || q.type === "people" ? searchPeople(viewer, q.q, off, lim) : null,
      all || q.type === "tags" ? searchTags(q.q, off, lim) : null,
      all || q.type === "posts"
        ? searchPosts(viewer, q.q, off, all ? Math.min(q.limit, 10) : q.limit)
        : null,
    ]);
    return {
      people: people?.people ?? [],
      tags: tags?.tags ?? [],
      posts: found?.posts ?? [],
      hasMore: all
        ? Boolean(people?.more || tags?.more || found?.more)
        : Boolean((people ?? tags ?? found)?.more),
    };
  }

  /** Drop cached rankings and shortlists (used by tests and after moderation actions). */
  function clearCaches() {
    rankCache.clear();
    shared.clear();
    latest.clear();
  }

  return { feed, topics, creators, search, clearCaches };
}
export type DiscoverService = ReturnType<typeof createDiscoverService>;
