import type { AnalyticsEvent, InsightsDto, PostInsight } from "@veya/shared";
import { sql } from "drizzle-orm";
import type { Database } from "../../db/client";
import { pgArray } from "../../lib/sql";
import { POST_JOINS, visibleSql } from "../express/access";
import { completionRate, MIN_PLAYS } from "./ranking";

/**
 * Privacy-minimal analytics (ADR 0016).
 *
 * What is stored: per-post daily COUNTERS, per-profile daily visit COUNTS, and the days a person was active.
 * What is not: who viewed or played what, IP addresses, devices, user agents, scroll positions or timings.
 * `event_seen` only stops one person inflating a counter and is deleted after two days.
 * People can opt out (preference), and browsers sending Global Privacy Control or Do-Not-Track are honoured.
 */

export interface RecordResult {
  accepted: number;
  /** Why nothing was recorded, if so. */
  skipped?: "signed_out" | "opted_out" | "browser_signal";
}

type MetricRow = {
  impressions: number;
  plays: number;
  completions: number;
  voice_replies: number;
  profile_visits: number;
  follows: number;
  shares: number;
  invitations: number;
  active_users: number;
  returning_users: number;
};

export function createAnalyticsService(db: Database) {
  async function record(
    viewer: string | null,
    events: AnalyticsEvent[],
    browser: { gpc?: string; dnt?: string },
  ): Promise<RecordResult> {
    if (!viewer) return { accepted: 0, skipped: "signed_out" };
    if (browser.gpc === "1" || browser.dnt === "1")
      return { accepted: 0, skipped: "browser_signal" };
    const pref = await db.execute<{ analytics_opt_out: boolean }>(
      sql`select analytics_opt_out from user_preferences where user_id = ${viewer}`,
    );
    if (pref.rows[0]?.analytics_opt_out) return { accepted: 0, skipped: "opted_out" };

    let accepted = 0;
    const postEvents = events.filter(
      (e): e is Extract<AnalyticsEvent, { postId: string }> => "postId" in e,
    );
    if (postEvents.length) {
      const ids = [...new Set(postEvents.map((e) => e.postId))];
      // Only posts this person can see, that are not their own and (for plays) are audio or video.
      const vis = await db.execute<{ id: string; kind: string }>(sql`
        select x.id, x.kind from posts x ${POST_JOINS}
        where x.id = any(${pgArray(ids, "uuid")}) and x.status = 'published' and x.author_id <> ${viewer}
          and ${visibleSql(viewer)}`);
      const kind = new Map(vis.rows.map((r) => [r.id, r.kind]));
      const order = { impression: 0, play: 1, complete: 2 } as const;
      const sorted = [...postEvents].sort((a, b) => order[a.type] - order[b.type]);
      const delta = new Map<string, { i: number; p: number; c: number }>();
      for (const e of sorted) {
        const k = kind.get(e.postId);
        if (!k || (e.type !== "impression" && k === "text")) continue;
        if (e.type === "complete") {
          const played = await db.execute(
            sql`select 1 from event_seen where user_id = ${viewer} and kind = 'play' and subject_id = ${e.postId} and day = current_date`,
          );
          if (played.rows.length === 0) continue; // finishing needs a play first
        }
        const fresh = await db.execute(sql`
          insert into event_seen (user_id, kind, subject_id, day) values (${viewer}, ${e.type}, ${e.postId}, current_date)
          on conflict do nothing returning 1`);
        if (fresh.rows.length === 0) continue;
        const d = delta.get(e.postId) ?? { i: 0, p: 0, c: 0 };
        if (e.type === "impression") d.i++;
        else if (e.type === "play") d.p++;
        else d.c++;
        delta.set(e.postId, d);
        accepted++;
      }
      for (const [postId, d] of delta)
        await db.execute(sql`
          insert into post_stats_daily (post_id, day, impressions, plays, completions)
          values (${postId}, current_date, ${d.i}, ${d.p}, ${d.c})
          on conflict (post_id, day) do update set impressions = post_stats_daily.impressions + ${d.i},
            plays = post_stats_daily.plays + ${d.p}, completions = post_stats_daily.completions + ${d.c}`);
    }

    for (const e of events) {
      if (e.type === "profile_visit") {
        const t = await db.execute<{ user_id: string }>(
          sql`select pr.user_id from profiles pr join users u on u.id = pr.user_id and u.status = 'active'
              where pr.handle = ${e.username.toLowerCase()} and pr.user_id <> ${viewer}`,
        );
        const target = t.rows[0]?.user_id;
        if (!target) continue;
        const fresh = await db.execute(sql`
          insert into event_seen (user_id, kind, subject_id, day) values (${viewer}, 'profile_visit', ${target}, current_date)
          on conflict do nothing returning 1`);
        if (fresh.rows.length === 0) continue;
        await db.execute(sql`
          insert into profile_visits_daily (user_id, day, visits) values (${target}, current_date, 1)
          on conflict (user_id, day) do update set visits = profile_visits_daily.visits + 1`);
        accepted++;
      } else if (e.type === "visit") {
        const r = await db.execute(sql`
          insert into activity_days (user_id, day, "returning")
          values (${viewer}, current_date, exists(select 1 from activity_days where user_id = ${viewer} and day < current_date))
          on conflict do nothing returning 1`);
        if (r.rows.length) accepted++;
      }
    }
    return { accepted };
  }

  /** What an author may see about their own posts: counts only. */
  async function insights(me: string, days: number): Promise<InsightsDto> {
    const rows = await db.execute<{
      id: string;
      kind: "text" | "voice" | "video";
      voice_kind: "natural" | "musical" | null;
      published_at: string;
      impressions: number;
      plays: number;
      completions: number;
      replies: number;
      reactions: number;
      reposts: number;
    }>(sql`
      select x.id, x.kind, x.voice_kind, x.published_at::text,
        coalesce((select sum(impressions) from post_stats_daily s where s.post_id = x.id), 0)::int as impressions,
        coalesce((select sum(plays) from post_stats_daily s where s.post_id = x.id), 0)::int as plays,
        coalesce((select sum(completions) from post_stats_daily s where s.post_id = x.id), 0)::int as completions,
        (select count(*)::int from posts r where r.parent_id = x.id and r.status = 'published' and r.author_id <> x.author_id) as replies,
        (select count(*)::int from post_reactions pr where pr.post_id = x.id) as reactions,
        (select count(*)::int from reposts rp where rp.post_id = x.id) as reposts
      from posts x
      where x.author_id = ${me} and x.parent_id is null and x.status = 'published'
        and x.published_at > now() - make_interval(days => ${days}::int)
      order by x.published_at desc limit 50`);
    const pv = await db.execute<{ n: number }>(sql`
      select coalesce(sum(visits), 0)::int as n from profile_visits_daily
      where user_id = ${me} and day > current_date - ${days}::int`);
    const ad = await db.execute<{ n: number }>(sql`
      select count(*)::int as n from activity_days where user_id = ${me} and day > current_date - ${days}::int`);
    const posts: PostInsight[] = rows.rows.map((r) => ({
      postId: r.id,
      kind: r.kind,
      voiceKind: r.voice_kind,
      publishedAt: r.published_at,
      impressions: r.impressions,
      plays: r.plays,
      completions: r.completions,
      completionRate:
        completionRate(r.plays, r.completions) === null ? null : r.completions / r.plays,
      replies: r.replies,
      reactions: r.reactions,
      reposts: r.reposts,
    }));
    return { days, posts, profileVisits: pv.rows[0]?.n ?? 0, activeDays: ad.rows[0]?.n ?? 0 };
  }

  /** Product-wide counts for the operator (no identities): the figures the prompt asks to instrument. */
  async function metrics(days: number) {
    const r = await db.execute<MetricRow>(sql`
      select
        coalesce((select sum(impressions) from post_stats_daily where day > current_date - ${days}::int), 0)::int as impressions,
        coalesce((select sum(plays) from post_stats_daily where day > current_date - ${days}::int), 0)::int as plays,
        coalesce((select sum(completions) from post_stats_daily where day > current_date - ${days}::int), 0)::int as completions,
        (select count(*)::int from posts where parent_id is not null and kind = 'voice' and created_at > now() - make_interval(days => ${days}::int)) as voice_replies,
        coalesce((select sum(visits) from profile_visits_daily where day > current_date - ${days}::int), 0)::int as profile_visits,
        (select count(*)::int from follows where created_at > now() - make_interval(days => ${days}::int)) as follows,
        (select count(*)::int from reposts where created_at > now() - make_interval(days => ${days}::int)) as shares,
        (select count(*)::int from invitations where created_at > now() - make_interval(days => ${days}::int)) as invitations,
        (select count(distinct user_id)::int from activity_days where day > current_date - ${days}::int) as active_users,
        (select count(distinct user_id)::int from activity_days where "returning" and day > current_date - ${days}::int) as returning_users`);
    const m = r.rows[0] as MetricRow;
    return {
      days,
      ...m,
      completionRate: m.plays >= MIN_PLAYS ? m.completions / m.plays : null,
    };
  }

  /** Housekeeping: drop de-duplication rows older than yesterday. */
  async function purge(): Promise<number> {
    const r = await db.execute(
      sql`delete from event_seen where day < current_date - 1 returning 1`,
    );
    return r.rows.length;
  }

  return { record, insights, metrics, purge };
}
export type AnalyticsService = ReturnType<typeof createAnalyticsService>;
