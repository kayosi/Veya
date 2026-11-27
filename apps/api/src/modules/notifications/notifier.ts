import type { NotificationKind } from "@veya/shared";
import { sql } from "drizzle-orm";
import type { AppContext } from "../../lib/context";
import { pushFor } from "./push";

/** Which preference switches each kind off. Reminders are off unless the person turned them on. */
const PREF: Record<NotificationKind, string> = {
  follow: "notify_new_follower",
  follow_request: "notify_follow_request",
  reaction: "notify_reactions",
  reply: "notify_replies",
  voice_reply: "notify_replies",
  mention: "notify_mentions",
  message: "notify_messages",
  invitation: "notify_invites",
  invitation_accepted: "notify_invites",
  group_invite: "notify_invites",
  community_invite: "notify_community",
  community_request: "notify_community",
  community_approved: "notify_community",
  community_role: "notify_community",
  community_removed: "notify_community",
  community_discussion: "notify_community",
  reminder: "notify_reminders",
  // Safety notices are sent whatever the preferences say (the call passes `force`).
  moderation: "notify_community",
  report_update: "notify_community",
};

export interface NotifyInput {
  userId: string;
  kind: NotificationKind;
  actorId?: string | null;
  postId?: string | null;
  conversationId?: string | null;
  communityId?: string | null;
  /** Repeats of the same key collapse into one unread line with a count. */
  dedupeKey?: string | null;
  data?: Record<string, string | number | boolean | null>;
  /** Moderation and safety notices ignore the person's "community" switch only for the affected person. */
  force?: boolean;
}

export function createNotifier(ctx: AppContext) {
  const { db, hub, log } = ctx;

  async function unread(userId: string): Promise<number> {
    const r = await db.execute<{ n: number }>(
      sql`select count(*)::int as n from notifications where user_id = ${userId} and read_at is null`,
    );
    return r.rows[0]?.n ?? 0;
  }

  /**
   * Records a notification if the person wants it and may receive it. Never throws: a notification must
   * not be able to break the action that caused it.
   */
  async function notify(n: NotifyInput): Promise<boolean> {
    try {
      if (n.actorId && n.actorId === n.userId) return false;
      const col = sql.raw(PREF[n.kind]);
      const ok = await db.execute<{ allowed: boolean }>(sql`
        select ${col} as allowed from users u
          join user_preferences up on up.user_id = u.id
          join profiles p on p.user_id = u.id
        where u.id = ${n.userId} and u.status = 'active' and p.onboarding_completed_at is not null
          ${
            n.actorId
              ? sql`and not exists(select 1 from blocks b where (b.blocker_id = ${n.userId} and b.blocked_id = ${n.actorId})
                                    or (b.blocker_id = ${n.actorId} and b.blocked_id = ${n.userId}))`
              : sql``
          }
          ${
            n.actorId && !n.force
              ? sql`and not exists(select 1 from user_mutes um where um.user_id = ${n.userId} and um.muted_id = ${n.actorId})`
              : sql``
          }`);
      const row = ok.rows[0];
      if (!row || (!row.allowed && !n.force)) return false;
      const r = await db.execute<{ inserted: boolean }>(sql`
        insert into notifications (user_id, kind, actor_id, post_id, conversation_id, community_id, dedupe_key, data)
        values (${n.userId}, ${n.kind}, ${n.actorId ?? null}, ${n.postId ?? null}, ${n.conversationId ?? null},
                ${n.communityId ?? null}, ${n.dedupeKey ?? null}, ${JSON.stringify(n.data ?? {})}::jsonb)
        on conflict (user_id, dedupe_key) where dedupe_key is not null and read_at is null
        do update set count = notifications.count + 1, actor_id = excluded.actor_id, at = now(),
                      data = excluded.data
        returning (xmax = 0) as inserted`);
      const inserted = r.rows[0]?.inserted ?? false;
      hub.send(n.userId, { type: "notification.new", unread: await unread(n.userId) });
      // Push only when a new line appears and the person has no open VEYA window to see it in.
      if (inserted && !hub.isOnline(n.userId)) void pushFor(ctx).send(n.userId);
      return true;
    } catch (e) {
      log.warn({ err: String(e), kind: n.kind }, "notification not recorded");
      return false;
    }
  }

  /** Marks private-message notifications for one conversation as read (called when it is read). */
  async function readConversation(userId: string, conversationId: string): Promise<void> {
    const r = await db.execute(sql`
      update notifications set read_at = now()
      where user_id = ${userId} and kind = 'message' and conversation_id = ${conversationId} and read_at is null`);
    if ((r.rowCount ?? 0) > 0)
      hub.send(userId, { type: "notification.new", unread: await unread(userId) });
  }

  /** Housekeeping: read lines after 90 days, unread after 180. */
  async function purge(): Promise<number> {
    const r = await db.execute(sql`
      delete from notifications
      where (read_at is not null and read_at < now() - interval '90 days')
         or created_at < now() - interval '180 days'`);
    return r.rowCount ?? 0;
  }

  return { notify, unread, readConversation, purge };
}
export type Notifier = ReturnType<typeof createNotifier>;

const notifiers = new WeakMap<object, Notifier>();
/** One notifier per application context, shared by every module that raises notifications. */
export function notifierFor(ctx: AppContext): Notifier {
  let n = notifiers.get(ctx);
  if (!n) {
    n = createNotifier(ctx);
    notifiers.set(ctx, n);
  }
  return n;
}
