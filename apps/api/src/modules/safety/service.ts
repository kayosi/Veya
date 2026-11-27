import type {
  AppealDto,
  ModerationActionDto,
  ModerationKind,
  ReportDetail,
  ReportQueueItem,
  ReportReason,
  ResolveReportInput,
  RestrictionScope,
  StaffAppealItem,
  StandingDto,
} from "@veya/shared";
import { sql } from "drizzle-orm";
import type { AppContext } from "../../lib/context";
import { dummyHash, verifyPassword } from "../../lib/crypto";
import { AppError } from "../../lib/errors";
import { revokeAllSessions } from "../auth/session";
import { assertNotLocked, clearFailures, recordFailure } from "../auth/throttle";
import { notifierFor } from "../notifications/notifier";

const APPEAL_WINDOW_DAYS = 30;
const RANK = sql`case r.priority when 'urgent' then 0 when 'high' then 1 else 2 end`;

type StaffRole = "moderator" | "admin";
type ActionRow = {
  id: string;
  kind: ModerationKind;
  scope: RestrictionScope | null;
  public_reason: string;
  expires_at: Date | null;
  reversed_at: Date | null;
  created_at: Date;
  appeal_id: string | null;
  appeal_status: AppealDto["status"] | null;
  appeal_message: string | null;
  appeal_note: string | null;
  appeal_at: Date | null;
  appeal_decided_at: Date | null;
};

export function createSafetyService(ctx: AppContext) {
  const { db, hub, storage } = ctx;
  const notifier = notifierFor(ctx);
  const notFound = () => new AppError("NOT_FOUND", "That doesn't exist.");

  // ── Muting ────────────────────────────────────────────────────────────
  async function mute(me: string, username: string): Promise<void> {
    const r = await db.execute<{ user_id: string }>(
      sql`select p.user_id from profiles p join users u on u.id = p.user_id
          where lower(p.handle) = lower(${username}) and u.status = 'active'`,
    );
    const target = r.rows[0]?.user_id;
    if (!target) throw new AppError("NOT_FOUND", "That person doesn't exist.");
    if (target === me) throw new AppError("VALIDATION_ERROR", "You can't mute yourself.");
    const count = await db.execute<{ n: number }>(
      sql`select count(*)::int as n from user_mutes where user_id = ${me}`,
    );
    if ((count.rows[0]?.n ?? 0) >= 500)
      throw new AppError("VALIDATION_ERROR", "You've muted a lot of people. Unmute some first.");
    await db.execute(
      sql`insert into user_mutes (user_id, muted_id) values (${me}, ${target}) on conflict do nothing`,
    );
  }
  async function unmute(me: string, username: string): Promise<void> {
    await db.execute(sql`
      delete from user_mutes where user_id = ${me}
        and muted_id = (select user_id from profiles where lower(handle) = lower(${username}))`);
  }
  async function listMutes(me: string) {
    const r = await db.execute<{ handle: string; display_name: string }>(sql`
      select p.handle, p.display_name from user_mutes m join profiles p on p.user_id = m.muted_id
      where m.user_id = ${me} order by m.created_at desc limit 500`);
    return r.rows.map((x) => ({ username: x.handle, displayName: x.display_name }));
  }

  // ── What the person sees about decisions on their account ──────────────
  async function standing(userId: string): Promise<StandingDto> {
    const u = await db.execute<{ status: string }>(
      sql`select status from users where id = ${userId}`,
    );
    const rows = await db.execute<ActionRow>(sql`
      select a.id, a.kind, a.scope, a.public_reason, a.expires_at, a.reversed_at, a.created_at,
             ap.id as appeal_id, ap.status as appeal_status, ap.message as appeal_message,
             ap.decision_note as appeal_note, ap.created_at as appeal_at, ap.decided_at as appeal_decided_at
      from moderation_actions a left join appeals ap on ap.action_id = a.id
      where a.target_user_id = ${userId} order by a.created_at desc limit 50`);
    const now = Date.now();
    const actions: ModerationActionDto[] = rows.rows.map((a) => {
      const reversed = a.reversed_at !== null;
      const created = new Date(a.created_at).getTime();
      const expired = a.expires_at !== null && new Date(a.expires_at).getTime() <= now;
      return {
        id: a.id,
        kind: a.kind,
        scope: a.scope,
        reason: a.public_reason,
        expiresAt: a.expires_at ? new Date(a.expires_at).toISOString() : null,
        active: !reversed && !expired && a.kind !== "warn" && a.kind !== "remove_content",
        reversed,
        createdAt: new Date(a.created_at).toISOString(),
        canAppeal: !reversed && !a.appeal_id && now - created < APPEAL_WINDOW_DAYS * 86_400_000,
        appeal: a.appeal_id
          ? {
              id: a.appeal_id,
              status: a.appeal_status as AppealDto["status"],
              message: a.appeal_message ?? "",
              decisionNote: a.appeal_note,
              createdAt: new Date(a.appeal_at as Date).toISOString(),
              decidedAt: a.appeal_decided_at ? new Date(a.appeal_decided_at).toISOString() : null,
            }
          : null,
      };
    });
    return { suspended: u.rows[0]?.status === "suspended", actions };
  }

  async function appeal(userId: string, actionId: string, message: string): Promise<AppealDto> {
    const a = await db.execute<{ created_at: Date; reversed_at: Date | null }>(
      sql`select created_at, reversed_at from moderation_actions where id = ${actionId} and target_user_id = ${userId}`,
    );
    const row = a.rows[0];
    if (!row) throw notFound();
    if (row.reversed_at) throw new AppError("CONFLICT", "That decision has already been reversed.");
    if (Date.now() - new Date(row.created_at).getTime() > APPEAL_WINDOW_DAYS * 86_400_000)
      throw new AppError("FORBIDDEN", `Appeals must be sent within ${APPEAL_WINDOW_DAYS} days.`);
    const ins = await db.execute<{ id: string; created_at: Date }>(sql`
      insert into appeals (user_id, action_id, message) values (${userId}, ${actionId}, ${message})
      on conflict (action_id) do nothing returning id, created_at`);
    const created = ins.rows[0];
    if (!created) throw new AppError("CONFLICT", "You've already appealed this decision.");
    return {
      id: created.id,
      status: "open",
      message,
      decisionNote: null,
      createdAt: new Date(created.created_at).toISOString(),
      decidedAt: null,
    };
  }

  /** A suspended person cannot sign in, so they prove who they are with their email and password. */
  async function appealSuspended(email: string, password: string, message: string): Promise<void> {
    const key = `appeal:${email}`;
    await assertNotLocked(db, key);
    const c = await db.execute<{ user_id: string; password_hash: string }>(
      sql`select user_id, password_hash from user_credentials where email = ${email}`,
    );
    const cred = c.rows[0];
    const ok = await verifyPassword(cred?.password_hash ?? (await dummyHash()), password);
    if (!cred || !ok) {
      await recordFailure(db, key);
      throw new AppError("INVALID_CREDENTIALS", "That email and password don't match.");
    }
    await clearFailures(db, key);
    const s = await db.execute<{ id: string }>(sql`
      select a.id from moderation_actions a join users u on u.id = a.target_user_id
      where a.target_user_id = ${cred.user_id} and a.kind = 'suspend' and a.reversed_at is null
        and u.status = 'suspended'
      order by a.created_at desc limit 1`);
    const id = s.rows[0]?.id;
    if (!id)
      throw new AppError(
        "FORBIDDEN",
        "This account isn't suspended, so there is nothing to appeal.",
      );
    await appeal(cred.user_id, id, message);
  }

  // ── Staff ─────────────────────────────────────────────────────────────
  async function staffRole(userId: string): Promise<StaffRole | null> {
    const r = await db.execute<{ staff_role: StaffRole | null }>(
      sql`select staff_role from users where id = ${userId} and status = 'active'`,
    );
    return r.rows[0]?.staff_role ?? null;
  }
  /** Anyone who isn't staff gets the same answer as for a URL that doesn't exist. */
  async function requireStaff(userId: string): Promise<StaffRole> {
    const role = await staffRole(userId);
    if (!role) throw notFound();
    return role;
  }

  type QueueRow = {
    id: string;
    target_type: ReportQueueItem["target"];
    reason: ReportReason;
    priority: ReportQueueItem["priority"];
    status: ReportQueueItem["status"];
    handle: string | null;
    has_audio: boolean;
    about: number;
    created_at: Date;
  };
  const toItem = (r: QueueRow): ReportQueueItem => ({
    id: r.id,
    target: r.target_type,
    reason: r.reason,
    priority: r.priority,
    status: r.status,
    targetUsername: r.handle,
    hasEvidenceAudio: r.has_audio,
    reportsAboutPerson: r.about,
    createdAt: new Date(r.created_at).toISOString(),
  });

  async function listReports(
    staffId: string,
    q: { status: string; cursor?: string | undefined; limit: number },
  ) {
    await requireStaff(staffId);
    const offset = Math.max(0, Number(q.cursor ?? 0) || 0);
    const rows = await db.execute<QueueRow>(sql`
      select r.id, r.target_type, r.reason, r.priority, r.status, p.handle,
             (r.evidence_key is not null) as has_audio,
             (select count(*)::int from reports r2 where r2.target_user_id = r.target_user_id and r.target_user_id is not null) as about,
             r.created_at
      from reports r left join profiles p on p.user_id = r.target_user_id
      where r.status = ${q.status}
      order by ${RANK}, r.created_at, r.id
      limit ${q.limit + 1} offset ${offset}`);
    const more = rows.rows.length > q.limit;
    return {
      items: rows.rows.slice(0, q.limit).map(toItem),
      nextCursor: more ? String(offset + q.limit) : null,
    };
  }

  async function reportDetail(staffId: string, id: string): Promise<ReportDetail> {
    await requireStaff(staffId);
    const rows = await db.execute<
      QueueRow & {
        details: string | null;
        snapshot: Record<string, unknown> | null;
        post_id: string | null;
        target_user_id: string | null;
      }
    >(sql`
      select r.id, r.target_type, r.reason, r.priority, r.status, p.handle,
             (r.evidence_key is not null) as has_audio,
             (select count(*)::int from reports r2 where r2.target_user_id = r.target_user_id and r.target_user_id is not null) as about,
             r.created_at, r.details, r.snapshot, r.post_id, r.target_user_id
      from reports r left join profiles p on p.user_id = r.target_user_id where r.id = ${id}`);
    const r = rows.rows[0];
    if (!r) throw notFound();
    const prior = r.target_user_id
      ? await db.execute<{ kind: ModerationKind; created_at: Date; public_reason: string }>(sql`
          select kind, created_at, public_reason from moderation_actions
          where target_user_id = ${r.target_user_id} order by created_at desc limit 20`)
      : { rows: [] };
    return {
      ...toItem(r),
      details: r.details,
      snapshot: r.snapshot,
      postId: r.post_id,
      priorActions: prior.rows.map((a) => ({
        kind: a.kind,
        createdAt: new Date(a.created_at).toISOString(),
        reason: a.public_reason,
      })),
    };
  }

  /** The copy kept when the report was made; staff only. */
  async function evidenceAudio(staffId: string, id: string): Promise<Buffer> {
    await requireStaff(staffId);
    const r = await db.execute<{ evidence_key: string | null }>(
      sql`select evidence_key from reports where id = ${id}`,
    );
    const key = r.rows[0]?.evidence_key;
    const data = key ? await storage.get(key) : null;
    if (!data) throw notFound();
    return data;
  }

  async function resolveReport(
    staffId: string,
    reportId: string,
    input: ResolveReportInput,
  ): Promise<{ status: "actioned" | "dismissed" }> {
    const role = await requireStaff(staffId);
    const rr = await db.execute<{
      id: string;
      reporter_id: string;
      target_user_id: string | null;
      post_id: string | null;
      message_id: string | null;
      status: string;
    }>(
      sql`select id, reporter_id, target_user_id, post_id, message_id, status from reports where id = ${reportId}`,
    );
    const rep = rr.rows[0];
    if (!rep) throw notFound();
    if (rep.status !== "open")
      throw new AppError("CONFLICT", "Someone has already decided this report.");

    if (input.outcome === "dismiss") {
      const done = await db.execute(
        sql`update reports set status = 'dismissed', resolved_by = ${staffId}, resolved_at = now()
            where id = ${reportId} and status = 'open'`,
      );
      if ((done.rowCount ?? 0) === 0)
        throw new AppError("CONFLICT", "Someone has already decided this report.");
      await notifier.notify({
        userId: rep.reporter_id,
        kind: "report_update",
        force: true,
        dedupeKey: `report:${reportId}`,
      });
      return { status: "dismissed" };
    }

    const target = rep.target_user_id;
    if (!target) throw new AppError("VALIDATION_ERROR", "This report has no person to act on.");
    if (target === staffId) throw new AppError("FORBIDDEN", "You can't act on your own account.");
    const t = await db.execute<{ staff_role: StaffRole | null; status: string }>(
      sql`select staff_role, status from users where id = ${target}`,
    );
    const tr = t.rows[0];
    if (!tr) throw notFound();
    if (tr.staff_role === "admin" || (tr.staff_role === "moderator" && role !== "admin"))
      throw new AppError(
        "FORBIDDEN",
        "Decisions about staff accounts need an admin, and none about admins.",
      );
    if (input.outcome === "suspend" && input.days === undefined && role !== "admin")
      throw new AppError("FORBIDDEN", "Only an admin can suspend without an end date.");

    const note = "note" in input ? (input.note ?? null) : null;
    const reason = "publicReason" in input ? input.publicReason : "";
    const kind: ModerationKind =
      input.outcome === "remove_content" ? "remove_content" : input.outcome;
    const days = "days" in input ? input.days : undefined;
    const expires = days ? new Date(Date.now() + days * 86_400_000) : null;
    const scope = input.outcome === "restrict" ? input.scope : null;
    let postId: string | null = null;

    await db.transaction(async (tx) => {
      const claim = await tx.execute(
        sql`update reports set status = 'actioned', resolved_by = ${staffId}, resolved_at = now()
            where id = ${reportId} and status = 'open'`,
      );
      if ((claim.rowCount ?? 0) === 0)
        throw new AppError("CONFLICT", "Someone has already decided this report.");
      if (kind === "remove_content") {
        if (rep.post_id) {
          const rm = await tx.execute(
            sql`update posts set status = 'removed', updated_at = now()
                where id = ${rep.post_id} and status <> 'removed'`,
          );
          if ((rm.rowCount ?? 0) === 0)
            throw new AppError("CONFLICT", "That post is already gone.");
          postId = rep.post_id;
        } else if (rep.message_id) {
          await tx.execute(sql`
            update messages set deleted_at = now(), deleted_by = 'admin', body = null, voice_key = null,
              voice_seconds = null, voice_kind = null
            where id = ${rep.message_id} and deleted_at is null`);
        } else {
          throw new AppError("VALIDATION_ERROR", "This report has no content to remove.");
        }
      }
      if (kind === "suspend") {
        await tx.execute(
          sql`update users set status = 'suspended', suspended_until = ${expires}, updated_at = now()
              where id = ${target} and status in ('active', 'pending_deletion')`,
        );
      }
      await tx.execute(sql`
        insert into moderation_actions (report_id, actor_id, target_user_id, post_id, kind, scope, public_reason, internal_note, expires_at)
        values (${reportId}, ${staffId}, ${target}, ${postId}, ${kind}, ${scope}, ${reason}, ${note}, ${expires})`);
    });

    if (kind === "suspend") {
      await revokeAllSessions(db, target);
      hub.disconnectUser(target, 4003, "account suspended");
    }
    await notifier.notify({
      userId: target,
      kind: "moderation",
      force: true,
      data: { action: kind },
    });
    await notifier.notify({
      userId: rep.reporter_id,
      kind: "report_update",
      force: true,
      dedupeKey: `report:${reportId}`,
    });
    return { status: "actioned" };
  }

  // ── Appeals (staff) ─────────────────────────────────────────────────────
  async function listAppeals(staffId: string): Promise<StaffAppealItem[]> {
    await requireStaff(staffId);
    const r = await db.execute<{
      id: string;
      message: string;
      created_at: Date;
      handle: string;
      action_id: string;
      kind: ModerationKind;
      public_reason: string;
      actor_id: string | null;
    }>(sql`
      select ap.id, ap.message, ap.created_at, p.handle, a.id as action_id, a.kind, a.public_reason, a.actor_id
      from appeals ap join moderation_actions a on a.id = ap.action_id
        join profiles p on p.user_id = ap.user_id
      where ap.status = 'open' order by ap.created_at limit 100`);
    return r.rows.map((x) => ({
      id: x.id,
      message: x.message,
      createdAt: new Date(x.created_at).toISOString(),
      username: x.handle,
      action: {
        id: x.action_id,
        kind: x.kind,
        reason: x.public_reason,
        actorIsYou: x.actor_id === staffId,
      },
    }));
  }

  async function decideAppeal(
    staffId: string,
    appealId: string,
    decision: "uphold" | "overturn",
    note: string,
  ): Promise<void> {
    await requireStaff(staffId);
    const r = await db.execute<{
      user_id: string;
      status: string;
      action_id: string;
      kind: ModerationKind;
      actor_id: string | null;
      post_id: string | null;
    }>(sql`
      select ap.user_id, ap.status, a.id as action_id, a.kind, a.actor_id, a.post_id
      from appeals ap join moderation_actions a on a.id = ap.action_id where ap.id = ${appealId}`);
    const ap = r.rows[0];
    if (!ap) throw notFound();
    if (ap.status !== "open")
      throw new AppError("CONFLICT", "This appeal has already been decided.");
    // Four eyes: the person who made the decision cannot be the one who reviews it.
    if (ap.actor_id === staffId)
      throw new AppError("FORBIDDEN", "Another moderator has to review a decision you made.");

    await db.transaction(async (tx) => {
      const claim = await tx.execute(sql`
        update appeals set status = ${decision === "overturn" ? "overturned" : "upheld"},
          decided_by = ${staffId}, decision_note = ${note}, decided_at = now()
        where id = ${appealId} and status = 'open'`);
      if ((claim.rowCount ?? 0) === 0)
        throw new AppError("CONFLICT", "This appeal has already been decided.");
      if (decision !== "overturn") return;
      await tx.execute(
        sql`update moderation_actions set reversed_at = now() where id = ${ap.action_id}`,
      );
      if (ap.kind === "suspend") {
        await tx.execute(
          sql`update users set status = 'active', suspended_until = null, updated_at = now()
              where id = ${ap.user_id} and status = 'suspended'`,
        );
      }
      if (ap.kind === "remove_content" && ap.post_id) {
        await tx.execute(
          sql`update posts set status = 'published', updated_at = now() where id = ${ap.post_id} and status = 'removed'`,
        );
      }
    });
    await notifier.notify({
      userId: ap.user_id,
      kind: "moderation",
      force: true,
      data: { action: "appeal" },
    });
  }

  /** Time-limited suspensions end by themselves. Run from the purge job; login also checks lazily. */
  async function expireSuspensions(): Promise<number> {
    const r = await db.execute(sql`
      update users set status = 'active', suspended_until = null, updated_at = now()
      where status = 'suspended' and suspended_until is not null and suspended_until <= now()`);
    return r.rowCount ?? 0;
  }

  return {
    mute,
    unmute,
    listMutes,
    standing,
    appeal,
    appealSuspended,
    staffRole,
    requireStaff,
    listReports,
    reportDetail,
    evidenceAudio,
    resolveReport,
    listAppeals,
    decideAppeal,
    expireSuspensions,
  };
}
export type SafetyService = ReturnType<typeof createSafetyService>;
