import {
  COOLDOWN_AFTER_CANCEL_HOURS,
  COOLDOWN_AFTER_DECLINE_DAYS,
  COOLDOWN_AFTER_EXPIRY_DAYS,
  DECLINES_BEFORE_SUSPENSION,
  INVITE_EXPIRY_DAYS,
  INVITES_PER_DAY,
  INVITES_PER_DAY_NEW_ACCOUNT,
  type InvitationBox,
  type InvitationDto,
  type InvitationStatus,
  MAX_PENDING_SENT,
  type Page,
} from "@veya/shared";
import { sql } from "drizzle-orm";
import type { Database } from "../../db/client";
import { AppError } from "../../lib/errors";
import type { Notifier } from "../notifications/notifier";
import { assertAllowed } from "../safety/restrictions";
import { ensureDirectConversation } from "../talk/direct";
import type { UserService } from "../users/service";
import { type ContactPolicy, contactAllowed, resolveAccess } from "../users/visibility";

const DAY = 86_400_000;

/**
 * Pure cooldown rule: how long after a closed invitation the SENDER must wait before inviting the same
 * person again. Returns the instant they may try again, or null if they may now.
 */
export function cooldownUntil(
  last: { status: InvitationStatus; respondedAt: Date | null; expiresAt: Date } | null,
): Date | null {
  if (!last) return null;
  switch (last.status) {
    case "declined":
      return last.respondedAt
        ? new Date(last.respondedAt.getTime() + COOLDOWN_AFTER_DECLINE_DAYS * DAY)
        : null;
    case "expired":
      return new Date(last.expiresAt.getTime() + COOLDOWN_AFTER_EXPIRY_DAYS * DAY);
    case "cancelled":
      return last.respondedAt
        ? new Date(last.respondedAt.getTime() + COOLDOWN_AFTER_CANCEL_HOURS * 3_600_000)
        : null;
    default:
      return null;
  }
}

export function dailyCap(accountAgeMs: number): number {
  return accountAgeMs < DAY ? INVITES_PER_DAY_NEW_ACCOUNT : INVITES_PER_DAY;
}

type InvRow = {
  id: string;
  sender_id: string;
  recipient_id: string;
  status: InvitationStatus;
  note: string | null;
  topic: string | null;
  context_post_id: string | null;
  created_at: Date;
  expires_at: Date;
  responded_at: Date | null;
};

const iso = (d: Date | null) => (d ? new Date(d).toISOString() : null);

export function createInvitationService(
  db: Database,
  users: UserService,
  avatarUrl: (u: string, k: string | null) => string | null,
  notifier?: Notifier,
) {
  /** Overdue pending invitations become expired lazily, for the people involved, before every read or write. */
  const sweep = (userId: string) =>
    db.execute(sql`
      update invitations set status = 'expired', updated_at = now()
      where status = 'pending' and expires_at <= now() and (sender_id = ${userId} or recipient_id = ${userId})`);

  async function send(
    senderId: string,
    input: {
      username: string;
      note?: string | undefined;
      topic?: string | undefined;
      /** The public post this invitation continues. The caller has already checked they can see it. */
      contextPostId?: string | undefined;
    },
  ): Promise<InvitationDto> {
    await assertAllowed(db, senderId, "invitations");
    const target = await users.findByUsername(input.username);
    // Anything that must look nonexistent (blocked, hidden, unfinished, deleted) answers exactly like a typo.
    const notFound = new AppError("NOT_FOUND", "That person doesn't exist.");
    if (!target) throw notFound;
    const targetId = target.p.userId;
    if (targetId === senderId) throw new AppError("VALIDATION_ERROR", "You can't invite yourself.");

    const [rel, sender] = await Promise.all([
      users.relation(senderId, targetId),
      db.execute<{ onboarded: boolean; created_at: Date }>(
        sql`select p.onboarding_completed_at is not null as onboarded, u.created_at
            from profiles p join users u on u.id = p.user_id where p.user_id = ${senderId}`,
      ),
    ]);
    const s = sender.rows[0];
    if (!s?.onboarded)
      throw new AppError(
        "FORBIDDEN",
        "Finish setting up your profile before you send invitations.",
      );

    const access = resolveAccess(
      senderId,
      {
        userId: targetId,
        accountStatus: target.status,
        onboardingCompleted: target.p.onboardingCompletedAt !== null,
        profileVisibility: target.prefs.profileVisibility as never,
      },
      rel,
    );
    if (access === "none") throw notFound;
    if (!contactAllowed(target.prefs.whoCanInvite as ContactPolicy, rel))
      throw new AppError("FORBIDDEN", "This person isn't taking invitations right now.");

    if (input.topic) {
      const t = await db.execute(sql`select 1 from interests where slug = ${input.topic}`);
      if (t.rows.length === 0)
        throw new AppError("VALIDATION_ERROR", "The request is invalid.", [
          { path: "topic", message: "Choose a topic from the list." },
        ]);
    }

    const sent = await db.transaction(async (tx) => {
      // Serialise one sender's invitations so the caps below are exact under concurrency.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${senderId}, 0))`);
      await tx.execute(sql`
        update invitations set status = 'expired', updated_at = now()
        where status = 'pending' and expires_at <= now()
          and ((sender_id = ${senderId} and recipient_id = ${targetId}) or (sender_id = ${targetId} and recipient_id = ${senderId}))`);

      const live = await tx.execute<{ sender_id: string }>(sql`
        select sender_id from invitations
        where status = 'pending'
          and ((sender_id = ${senderId} and recipient_id = ${targetId}) or (sender_id = ${targetId} and recipient_id = ${senderId}))`);
      const open = live.rows[0];
      if (open)
        throw new AppError(
          "CONFLICT",
          open.sender_id === senderId
            ? "You've already invited this person."
            : "This person has already invited you. You can reply in your invitations.",
        );

      const stats = await tx.execute<{
        last_status: InvitationStatus | null;
        last_responded: Date | null;
        last_expires: Date | null;
        sent_24h: number;
        pending: number;
        declines_7d: number;
      }>(sql`
        select
          (select status from invitations where sender_id = ${senderId} and recipient_id = ${targetId} order by created_at desc limit 1) as last_status,
          (select responded_at from invitations where sender_id = ${senderId} and recipient_id = ${targetId} order by created_at desc limit 1) as last_responded,
          (select expires_at from invitations where sender_id = ${senderId} and recipient_id = ${targetId} order by created_at desc limit 1) as last_expires,
          (select count(*)::int from invitations where sender_id = ${senderId} and created_at > now() - interval '24 hours') as sent_24h,
          (select count(*)::int from invitations where sender_id = ${senderId} and status = 'pending') as pending,
          (select count(*)::int from invitations where sender_id = ${senderId} and status = 'declined' and responded_at > now() - interval '7 days') as declines_7d`);
      const st = stats.rows[0];
      if (!st) throw new AppError("INTERNAL_ERROR", "Something went wrong.");

      if (st.declines_7d >= DECLINES_BEFORE_SUSPENSION)
        throw new AppError(
          "RATE_LIMITED",
          "Several of your recent invitations were declined. Please wait a few days before inviting more people.",
        );
      if (st.sent_24h >= dailyCap(Date.now() - new Date(s.created_at).getTime()))
        throw new AppError(
          "RATE_LIMITED",
          "You've sent a lot of invitations today. Try again tomorrow.",
        );
      if (st.pending >= MAX_PENDING_SENT)
        throw new AppError(
          "RATE_LIMITED",
          "You have several invitations waiting for a reply. Cancel one or wait for answers.",
        );
      const until = cooldownUntil(
        st.last_status && st.last_expires
          ? {
              status: st.last_status,
              respondedAt: st.last_responded ? new Date(st.last_responded) : null,
              expiresAt: new Date(st.last_expires),
            }
          : null,
      );
      if (until && until.getTime() > Date.now())
        throw new AppError("FORBIDDEN", "You can't send this person another invitation right now.");

      try {
        const ins = await tx.execute<InvRow>(sql`
          insert into invitations (sender_id, recipient_id, note, topic, context_post_id, expires_at)
          values (${senderId}, ${targetId}, ${input.note || null}, ${input.topic ?? null}, ${input.contextPostId ?? null},
                  now() + make_interval(days => ${INVITE_EXPIRY_DAYS}))
          returning *`);
        const r = ins.rows[0] as InvRow;
        return {
          id: r.id,
          status: r.status,
          direction: "sent" as const,
          person: {
            username: target.p.handle,
            displayName: target.p.displayName,
            avatarUrl: avatarUrl(target.p.handle, target.p.avatarKey),
          },
          note: r.note,
          topic: r.topic,
          contextPostId: r.context_post_id,
          createdAt: iso(r.created_at) as string,
          expiresAt: iso(r.expires_at) as string,
          respondedAt: null,
        };
      } catch (e) {
        const code =
          (e as { code?: string; cause?: { code?: string } }).code ??
          (e as { cause?: { code?: string } }).cause?.code;
        if (code === "23505" || /invitations_one_pending/.test(String(e)))
          throw new AppError("CONFLICT", "There is already a pending invitation between you.");
        throw e;
      }
    });
    await notifier?.notify({
      userId: targetId,
      kind: "invitation",
      actorId: senderId,
      data: { invitationId: sent.id },
    });
    return sent;
  }

  /**
   * Answer or withdraw. `who` says which side may act. Not being that side looks exactly like the invitation
   * not existing, so ids cannot be probed.
   */
  async function transition(
    userId: string,
    id: string,
    action: "accept" | "decline" | "cancel",
  ): Promise<void> {
    await sweep(userId);
    const side = action === "cancel" ? sql`sender_id` : sql`recipient_id`;
    const found = await db.execute<{
      status: InvitationStatus;
      sender_id: string;
      recipient_id: string;
    }>(
      sql`select status, sender_id, recipient_id from invitations where id = ${id} and ${side} = ${userId}`,
    );
    const inv = found.rows[0];
    if (!inv) throw new AppError("NOT_FOUND", "That invitation doesn't exist.");
    const other = action === "cancel" ? inv.recipient_id : inv.sender_id;
    // If either side blocked the other, the invitation is gone.
    const rel = await users.relation(userId, other);
    if (rel.blockedByViewer || rel.blockedByTarget)
      throw new AppError("NOT_FOUND", "That invitation doesn't exist.");
    if (inv.status !== "pending")
      throw new AppError("CONFLICT", "This invitation is no longer open.");

    const next = action === "accept" ? "accepted" : action === "decline" ? "declined" : "cancelled";
    const done = await db.execute(sql`
      update invitations set status = ${next}, responded_at = now(), updated_at = now()
      where id = ${id} and ${side} = ${userId} and status = 'pending' and expires_at > now()`);
    if ((done.rowCount ?? 0) === 0)
      throw new AppError("CONFLICT", "This invitation is no longer open.");
    // Accepting opens the conversation (established: calls are allowed from the start).
    if (action === "accept")
      await ensureDirectConversation(db, inv.sender_id, inv.recipient_id, true);
    if (action === "accept")
      await notifier?.notify({
        userId: inv.sender_id,
        kind: "invitation_accepted",
        actorId: inv.recipient_id,
        data: { invitationId: id },
      });
  }

  const cursorOf = (at: Date, id: string) =>
    Buffer.from(JSON.stringify({ at: new Date(at).toISOString(), id })).toString("base64url");
  function parseCursor(c?: string) {
    if (!c) return null;
    try {
      const v = JSON.parse(Buffer.from(c, "base64url").toString("utf8")) as {
        at: string;
        id: string;
      };
      if (Number.isNaN(Date.parse(v.at)) || !/^[0-9a-f-]{36}$/.test(v.id)) throw new Error();
      return v;
    } catch {
      throw new AppError("VALIDATION_ERROR", "The request is invalid.", [
        { path: "cursor", message: "Invalid cursor." },
      ]);
    }
  }

  async function list(
    userId: string,
    box: InvitationBox,
    cursorRaw: string | undefined,
    limit: number,
  ): Promise<Page<InvitationDto>> {
    await sweep(userId);
    const cur = parseCursor(cursorRaw);
    // "sent" shows only pending ones: a declined invitation quietly disappears instead of shaming the sender.
    const where =
      box === "received"
        ? sql`i.recipient_id = ${userId} and i.status = 'pending'`
        : box === "sent"
          ? sql`i.sender_id = ${userId} and i.status = 'pending'`
          : sql`(i.sender_id = ${userId} or i.recipient_id = ${userId}) and i.status = 'accepted'`;
    const sortCol = box === "accepted" ? sql`i.responded_at` : sql`i.created_at`;
    const res = await db.execute<
      InvRow & { handle: string; display_name: string; avatar_key: string | null; sort_at: Date }
    >(sql`
      select i.*, ${sortCol} as sort_at, p.handle, p.display_name, p.avatar_key
      from invitations i
      join profiles p on p.user_id = case when i.sender_id = ${userId} then i.recipient_id else i.sender_id end
      join users u on u.id = p.user_id and u.status = 'active'
      where ${where}
        and p.onboarding_completed_at is not null
        and not exists (select 1 from blocks b
          where (b.blocker_id = ${userId} and b.blocked_id = p.user_id) or (b.blocker_id = p.user_id and b.blocked_id = ${userId}))
        ${cur ? sql`and (${sortCol}, i.id) < (${cur.at}::timestamptz, ${cur.id}::uuid)` : sql``}
      order by ${sortCol} desc, i.id desc
      limit ${limit + 1}`);
    const rows = res.rows.slice(0, limit);
    const last = rows[rows.length - 1];
    return {
      items: rows.map((r) => ({
        id: r.id,
        status: r.status,
        direction: r.sender_id === userId ? ("sent" as const) : ("received" as const),
        person: {
          username: r.handle,
          displayName: r.display_name,
          avatarUrl: avatarUrl(r.handle, r.avatar_key),
        },
        note: r.note,
        topic: r.topic,
        contextPostId: r.context_post_id,
        createdAt: iso(r.created_at) as string,
        expiresAt: iso(r.expires_at) as string,
        respondedAt: iso(r.responded_at),
      })),
      nextCursor: res.rows.length > limit && last ? cursorOf(last.sort_at, last.id) : null,
    };
  }

  async function pendingReceivedCount(userId: string): Promise<number> {
    await sweep(userId);
    const r = await db.execute<{ n: number }>(sql`
      select count(*)::int as n from invitations i
      join users u on u.id = i.sender_id and u.status = 'active'
      where i.recipient_id = ${userId} and i.status = 'pending'
        and not exists (select 1 from blocks b
          where (b.blocker_id = ${userId} and b.blocked_id = i.sender_id) or (b.blocker_id = i.sender_id and b.blocked_id = ${userId}))`);
    return r.rows[0]?.n ?? 0;
  }

  return {
    send,
    accept: (u: string, id: string) => transition(u, id, "accept"),
    decline: (u: string, id: string) => transition(u, id, "decline"),
    cancel: (u: string, id: string) => transition(u, id, "cancel"),
    list,
    pendingReceivedCount,
  };
}
export type InvitationService = ReturnType<typeof createInvitationService>;
