import { sql } from "drizzle-orm";
import type { Database } from "../../db/client";

/**
 * Aggregate product and safety counts. No identities, no content: every number is a count or a ratio.
 * Definitions are in docs/analytics.md. "Active" means the person opened the app on that UTC day (activity_days).
 */
export interface ProductMetrics {
  days: number;
  activity: {
    dau_yesterday: number;
    wau: number;
    mau: number;
    stickiness_dau_over_mau: number | null;
  };
  invitations: {
    sent: number;
    accepted: number;
    declined: number;
    expired: number;
    acceptanceRate: number | null;
  };
  messages: {
    text: number;
    voice_natural: number;
    voice_musical: number;
    musicalShareOfVoice: number | null;
  };
  voicePosts: {
    published_natural: number;
    published_musical: number;
    failed: number;
    processingSuccessRate: number | null;
  };
  safety: {
    reports: number;
    reports_urgent: number;
    reports_open_now: number;
    reports_actioned: number;
    reports_dismissed: number;
    median_hours_to_resolve: number | null;
    actions_warn: number;
    actions_restrict: number;
    actions_suspend: number;
    actions_remove_content: number;
    appeals: number;
    appeals_overturned: number;
    mutes_created: number;
    blocks_created: number;
  };
}

const ratio = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 1000) / 1000 : null);

export async function productMetrics(db: Database, days: number): Promise<ProductMetrics> {
  const n = Math.min(365, Math.max(1, Math.trunc(days)));
  const one = async <T extends Record<string, unknown>>(q: ReturnType<typeof sql>): Promise<T> =>
    ((await db.execute<T>(q)).rows[0] ?? {}) as T;
  const num = (v: unknown) => Number(v ?? 0);
  const since = sql`now() - make_interval(days => ${n})`;

  const act = await one(sql`
    select
      (select count(distinct user_id) from activity_days where day = (now() at time zone 'utc')::date - 1) as dau,
      (select count(distinct user_id) from activity_days where day > (now() at time zone 'utc')::date - 8) as wau,
      (select count(distinct user_id) from activity_days where day > (now() at time zone 'utc')::date - 31) as mau`);
  const inv = await one(sql`
    select count(*) as sent,
      count(*) filter (where status = 'accepted') as accepted,
      count(*) filter (where status = 'declined') as declined,
      count(*) filter (where status = 'expired') as expired
    from invitations where created_at > ${since}`);
  const msg = await one(sql`
    select count(*) filter (where kind = 'text') as text,
      count(*) filter (where kind = 'voice' and coalesce(voice_kind, 'natural') <> 'musical') as natural,
      count(*) filter (where kind = 'voice' and voice_kind = 'musical') as musical
    from messages where created_at > ${since}`);
  const vp = await one(sql`
    select count(*) filter (where status = 'published' and voice_kind = 'natural') as nat,
      count(*) filter (where status = 'published' and voice_kind = 'musical') as mus,
      count(*) filter (where status = 'failed') as failed
    from posts where kind = 'voice' and parent_id is null and created_at > ${since}`);
  const rep = await one(sql`
    select count(*) as total,
      count(*) filter (where priority = 'urgent') as urgent,
      count(*) filter (where status = 'open') as open_now,
      count(*) filter (where status = 'actioned') as actioned,
      count(*) filter (where status = 'dismissed') as dismissed,
      percentile_cont(0.5) within group (order by extract(epoch from (resolved_at - created_at)) / 3600)
        filter (where resolved_at is not null) as median_h
    from reports where created_at > ${since}`);
  const mod = await one(sql`
    select count(*) filter (where kind = 'warn') as warn,
      count(*) filter (where kind = 'restrict') as restrict,
      count(*) filter (where kind = 'suspend') as suspend,
      count(*) filter (where kind = 'remove_content') as remove_content
    from moderation_actions where created_at > ${since}`);
  const ap = await one(sql`
    select count(*) as total, count(*) filter (where status = 'overturned') as overturned
    from appeals where created_at > ${since}`);
  const soc = await one(sql`
    select (select count(*) from user_mutes where created_at > ${since}) as mutes,
           (select count(*) from blocks where created_at > ${since}) as blocks`);

  const sent = num(inv.sent);
  const accepted = num(inv.accepted);
  const nat = num(msg.natural);
  const mus = num(msg.musical);
  const okVoice = num(vp.nat) + num(vp.mus);
  return {
    days: n,
    activity: {
      dau_yesterday: num(act.dau),
      wau: num(act.wau),
      mau: num(act.mau),
      stickiness_dau_over_mau: ratio(num(act.dau), num(act.mau)),
    },
    invitations: {
      sent,
      accepted,
      declined: num(inv.declined),
      expired: num(inv.expired),
      acceptanceRate: ratio(accepted, sent),
    },
    messages: {
      text: num(msg.text),
      voice_natural: nat,
      voice_musical: mus,
      musicalShareOfVoice: ratio(mus, nat + mus),
    },
    voicePosts: {
      published_natural: num(vp.nat),
      published_musical: num(vp.mus),
      failed: num(vp.failed),
      processingSuccessRate: ratio(okVoice, okVoice + num(vp.failed)),
    },
    safety: {
      reports: num(rep.total),
      reports_urgent: num(rep.urgent),
      reports_open_now: num(rep.open_now),
      reports_actioned: num(rep.actioned),
      reports_dismissed: num(rep.dismissed),
      median_hours_to_resolve:
        rep.median_h == null ? null : Math.round(num(rep.median_h) * 10) / 10,
      actions_warn: num(mod.warn),
      actions_restrict: num(mod.restrict),
      actions_suspend: num(mod.suspend),
      actions_remove_content: num(mod.remove_content),
      appeals: num(ap.total),
      appeals_overturned: num(ap.overturned),
      mutes_created: num(soc.mutes),
      blocks_created: num(soc.blocks),
    },
  };
}
