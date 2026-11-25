import { sql } from "drizzle-orm";
import type { AppContext } from "../../lib/context";
import { notifierFor } from "./notifier";

/** One reminder per person per week, at most, and only for something concrete someone is waiting on. */
export const REMINDER_AFTER_HOURS = 48;
export const REMINDER_MIN_GAP_DAYS = 7;

type Waiting = {
  user_id: string;
  about: "invitation" | "group" | "community";
  ref: string;
  actor_id: string | null;
  conversation_id: string | null;
  community_id: string | null;
  since: string;
};

/**
 * Gentle reminders, off unless the person turned on "Reminders" in their notification settings.
 *
 * What it will remind about: a conversation invitation, group invitation or community invitation that has
 * been waiting more than two days. What it will NOT do: nudge about streaks, unread counts, daily prompts,
 * or content from strangers; send more than one reminder per week; or remind about an invitation twice.
 * Run on a schedule: `pnpm --filter @veya/api reminders`.
 */
export async function sendReminders(ctx: AppContext, limit = 500): Promise<number> {
  const waiting = await ctx.db.execute<Waiting>(sql`
    with open as (
      select i.recipient_id as user_id, 'invitation'::text as about, i.sender_id as actor_id,
             null::uuid as conversation_id, null::uuid as community_id, i.created_at as since, i.id::text as ref
        from invitations i
        where i.status = 'pending' and i.expires_at > now() + interval '1 day'
          and i.created_at < now() - make_interval(hours => ${REMINDER_AFTER_HOURS})
      union all
      select m.user_id, 'group', m.invited_by, m.conversation_id, null, m.created_at, m.conversation_id::text
        from conversation_members m join conversations c on c.id = m.conversation_id and c.kind = 'group'
        where m.status = 'invited' and m.created_at < now() - make_interval(hours => ${REMINDER_AFTER_HOURS})
      union all
      select m.user_id, 'community', m.invited_by, null, m.community_id, m.created_at, m.community_id::text
        from community_members m
        where m.status = 'invited' and m.created_at < now() - make_interval(hours => ${REMINDER_AFTER_HOURS})
    )
    select distinct on (o.user_id) o.*
    from open o
      join user_preferences up on up.user_id = o.user_id and up.notify_reminders
      join users u on u.id = o.user_id and u.status = 'active'
    where not exists(select 1 from notifications n where n.user_id = o.user_id and n.kind = 'reminder'
                       and n.created_at > now() - make_interval(days => ${REMINDER_MIN_GAP_DAYS}))
      -- Never remind about the same thing twice.
      and not exists(select 1 from notifications n where n.user_id = o.user_id and n.kind = 'reminder'
                       and n.data->>'ref' = o.ref)
    order by o.user_id, o.since
    limit ${limit}`);
  const notifier = notifierFor(ctx);
  let sent = 0;
  for (const w of waiting.rows)
    if (
      await notifier.notify({
        userId: w.user_id,
        kind: "reminder",
        actorId: w.actor_id,
        conversationId: w.conversation_id,
        communityId: w.community_id,
        data: { about: w.about, ref: w.ref },
      })
    )
      sent++;
  return sent;
}
