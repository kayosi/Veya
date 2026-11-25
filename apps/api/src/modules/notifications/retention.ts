import { sql } from "drizzle-orm";
import type { Database } from "../../db/client";

type Row = {
  repeat_conversations: number;
  two_way_conversations: number;
  new_mutual_follows: number;
  new_connections_that_talked: number;
  communities: number;
  active_communities: number;
  community_discussions: number;
  community_replies: number;
  new_community_members: number;
  notifications_created: number;
  notifications_read: number;
  reminders_sent: number;
  reminders_read: number;
  push_devices: number;
};

/**
 * What the product is for: do people come back to the SAME people, and do connections turn into talk?
 * Aggregate counts only (no identities). Time-on-app and opens are deliberately not measured.
 */
export async function retentionMetrics(db: Database, days: number) {
  const r = await db.execute<Row>(sql`
    with w as (select now() - make_interval(days => ${days}::int) as since)
    select
      -- Direct conversations where both people wrote, on at least two different days.
      (select count(*)::int from (
         select m.conversation_id from messages m
           join conversations c on c.id = m.conversation_id and c.kind = 'direct', w
         where m.created_at > w.since
         group by m.conversation_id
         having count(distinct m.sender_id) >= 2
            and count(distinct (m.created_at at time zone 'UTC')::date) >= 2) t) as repeat_conversations,
      -- Direct conversations where both people wrote at all.
      (select count(*)::int from (
         select m.conversation_id from messages m
           join conversations c on c.id = m.conversation_id and c.kind = 'direct', w
         where m.created_at > w.since
         group by m.conversation_id having count(distinct m.sender_id) >= 2) t) as two_way_conversations,
      -- Mutual follows formed in the window.
      (select count(*)::int from follows a join follows b
         on b.follower_id = a.followee_id and b.followee_id = a.follower_id, w
       where a.status = 'active' and b.status = 'active' and a.follower_id < a.followee_id
         and greatest(a.created_at, b.created_at) > w.since) as new_mutual_follows,
      -- ...of which the two people have also actually talked (both wrote in a direct conversation).
      (select count(*)::int from follows a join follows b
         on b.follower_id = a.followee_id and b.followee_id = a.follower_id, w
       where a.status = 'active' and b.status = 'active' and a.follower_id < a.followee_id
         and greatest(a.created_at, b.created_at) > w.since
         and exists(
           select 1 from conversations c
             join conversation_members x on x.conversation_id = c.id and x.user_id = a.follower_id
             join conversation_members y on y.conversation_id = c.id and y.user_id = a.followee_id
           where c.kind = 'direct'
             and exists(select 1 from messages where conversation_id = c.id and sender_id = a.follower_id)
             and exists(select 1 from messages where conversation_id = c.id and sender_id = a.followee_id)
         )) as new_connections_that_talked,
      (select count(*)::int from communities) as communities,
      (select count(*)::int from (
         select r.community_id from posts x join posts r on r.id = coalesce(x.parent_id, x.id), w
         where r.community_id is not null and x.created_at > w.since and x.status = 'published'
         group by r.community_id having count(distinct x.author_id) >= 2) t) as active_communities,
      (select count(*)::int from posts x, w where x.community_id is not null and x.created_at > w.since) as community_discussions,
      (select count(*)::int from posts x join posts r on r.id = x.parent_id, w
         where r.community_id is not null and x.created_at > w.since) as community_replies,
      (select count(*)::int from community_members m, w where m.status = 'active' and m.created_at > w.since) as new_community_members,
      (select count(*)::int from notifications n, w where n.created_at > w.since) as notifications_created,
      (select count(*)::int from notifications n, w where n.created_at > w.since and n.read_at is not null) as notifications_read,
      (select count(*)::int from notifications n, w where n.created_at > w.since and n.kind = 'reminder') as reminders_sent,
      (select count(*)::int from notifications n, w where n.created_at > w.since and n.kind = 'reminder' and n.read_at is not null) as reminders_read,
      (select count(*)::int from push_subscriptions) as push_devices`);
  const m = r.rows[0] as Row;
  return {
    days,
    ...m,
    notificationReadRate:
      (m.notifications_created ?? 0) > 0
        ? (m.notifications_read ?? 0) / (m.notifications_created ?? 1)
        : null,
    shareOfNewConnectionsThatTalked:
      m.new_mutual_follows > 0 ? m.new_connections_that_talked / m.new_mutual_follows : null,
  };
}
