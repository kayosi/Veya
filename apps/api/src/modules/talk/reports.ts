import { randomUUID } from "node:crypto";
import { type createReportSchema, reportPriority } from "@veya/shared";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import type { AppContext } from "../../lib/context";
import { AppError } from "../../lib/errors";
import type { ExpressService } from "../express/service";
import type { UserService } from "../users/service";
import type { MessageRow } from "./core";
import type { TalkService } from "./service";

type ReportInput = z.output<typeof createReportSchema>;
export const MAX_REPORTS_PER_DAY = 20;
export const EVIDENCE_RETENTION_DAYS = 90;
export const REPORT_RETENTION_DAYS = 365;

/**
 * Reports keep a SNAPSHOT of what was reported (text, or a copy of a voice message) so evidence survives the
 * sender deleting it. There is no moderation console yet: reports are rows an operator reads (docs/talk.md).
 */
export function createReportService(
  ctx: AppContext,
  users: UserService,
  talk: TalkService,
  posts: ExpressService,
) {
  const { db, storage } = ctx;

  async function create(me: string, input: ReportInput): Promise<{ id: string }> {
    const day = await db.execute<{ n: number }>(
      sql`select count(*)::int as n from reports where reporter_id = ${me} and created_at > now() - interval '1 day'`,
    );
    if ((day.rows[0]?.n ?? 0) >= MAX_REPORTS_PER_DAY)
      throw new AppError(
        "RATE_LIMITED",
        "You've sent a lot of reports today. Please try again tomorrow.",
      );

    let targetUser: string | null = null;
    let messageId: string | null = null;
    let conversationId: string | null = null;
    let postId: string | null = null;
    let copyExt = "mp3";
    let snapshot: Record<string, unknown> = {};
    let copyFrom: string | null = null;
    let blockUsername: string | null = null;

    if (input.target === "user") {
      const row = await users.findByUsername(input.id);
      if (!row || row.p.userId === me)
        throw new AppError("NOT_FOUND", "That person doesn't exist.");
      const rel = await users.relation(me, row.p.userId);
      if (rel.blockedByTarget) throw new AppError("NOT_FOUND", "That person doesn't exist.");
      targetUser = row.p.userId;
      blockUsername = row.p.handle;
      snapshot = { username: row.p.handle, displayName: row.p.displayName, bio: row.p.bio };
    } else if (input.target === "message") {
      if (!/^[0-9a-f-]{36}$/.test(input.id))
        throw new AppError("NOT_FOUND", "That message doesn't exist.");
      const r = await db.execute<MessageRow>(sql`select * from messages where id = ${input.id}`);
      const m = r.rows[0];
      if (!m) throw new AppError("NOT_FOUND", "That message doesn't exist.");
      const c = await talk.load(me, m.conversation_id).catch(() => {
        throw new AppError("NOT_FOUND", "That message doesn't exist.");
      });
      if (Number(m.seq) <= Math.max(c.me.joined_seq, c.me.cleared_seq))
        throw new AppError("NOT_FOUND", "That message doesn't exist.");
      if (m.sender_id === me)
        throw new AppError("VALIDATION_ERROR", "You can't report your own message.");
      targetUser = m.sender_id;
      messageId = m.id;
      conversationId = m.conversation_id;
      snapshot = {
        kind: m.kind,
        body: m.body,
        voiceSeconds: m.voice_seconds,
        voiceKind: m.voice_kind,
        sentAt: new Date(m.created_at).toISOString(),
        deleted: m.deleted_at !== null,
      };
      if (m.voice_key && !m.deleted_at) copyFrom = m.voice_key;
      const sender = await db.execute<{ handle: string }>(
        sql`select handle from profiles where user_id = ${m.sender_id}`,
      );
      blockUsername = sender.rows[0]?.handle ?? null;
    } else if (input.target === "post") {
      const f = await posts.forReport(me, input.id);
      targetUser = f.row.author_id;
      postId = f.row.id;
      snapshot = f.snapshot;
      if (f.copyKey) {
        copyFrom = f.copyKey;
        copyExt = f.copyKey.split(".").pop() ?? "mp3";
      }
      const a = await db.execute<{ handle: string }>(
        sql`select handle from profiles where user_id = ${f.row.author_id}`,
      );
      blockUsername = a.rows[0]?.handle ?? null;
    } else {
      const c = await talk.load(me, input.id).catch(() => {
        throw new AppError("NOT_FOUND", "That conversation doesn't exist.");
      });
      conversationId = c.conv.id;
      targetUser = c.otherId;
      const recent = await talk.history(me, c.conv.id, { limit: 10 });
      snapshot = {
        kind: c.conv.kind,
        title: c.conv.title,
        recent: recent.messages
          .filter((m) => !m.mine)
          .map((m) => ({ from: m.sender.username, kind: m.kind, body: m.body, at: m.createdAt })),
      };
      if (c.otherId) {
        const o = await db.execute<{ handle: string }>(
          sql`select handle from profiles where user_id = ${c.otherId}`,
        );
        blockUsername = o.rows[0]?.handle ?? null;
      }
    }

    // The same person reporting the same thing again within a day is a duplicate, not a new report.
    const dup = await db.execute<{ id: string }>(sql`
      select id from reports where reporter_id = ${me} and target_type = ${input.target}
        and created_at > now() - interval '1 day'
        and coalesce(post_id::text, message_id::text, conversation_id::text, target_user_id::text) = ${postId ?? messageId ?? conversationId ?? targetUser}
      limit 1`);
    const id = dup.rows[0]?.id ?? randomUUID();
    if (!dup.rows[0]) {
      let evidenceKey: string | null = null;
      if (copyFrom && (messageId || postId)) {
        const data = await storage.get(copyFrom);
        if (data) {
          evidenceKey = `evidence/${id}/${messageId ?? postId}.${copyExt}`;
          await storage.put(evidenceKey, data);
        }
      }
      await db.execute(sql`
        insert into reports (id, reporter_id, target_type, target_user_id, message_id, conversation_id, post_id, reason, priority, details, snapshot, evidence_key)
        values (${id}, ${me}, ${input.target}, ${targetUser}, ${messageId}, ${conversationId}, ${postId}, ${input.reason}, ${reportPriority(input.reason)},
                ${input.details ?? null}, ${JSON.stringify(snapshot)}::jsonb, ${evidenceKey})`);
    }
    if (input.block && blockUsername) await users.block(me, blockUsername);
    return { id };
  }

  return { create };
}
export type ReportService = ReturnType<typeof createReportService>;

/** Retention: evidence copies after 90 days, report rows after 365. Run from the purge script. */
export async function maintainReports(ctx: Pick<AppContext, "db" | "storage">) {
  const old = await ctx.db.execute<{ id: string; evidence_key: string }>(sql`
    select id, evidence_key from reports
    where evidence_key is not null and created_at < now() - make_interval(days => ${EVIDENCE_RETENTION_DAYS})`);
  for (const r of old.rows) {
    await ctx.storage.delete(r.evidence_key);
    await ctx.db.execute(sql`update reports set evidence_key = null where id = ${r.id}`);
  }
  const gone = await ctx.db.execute(
    sql`delete from reports where created_at < now() - make_interval(days => ${REPORT_RETENTION_DAYS})`,
  );
  return { evidenceDeleted: old.rows.length, reportsDeleted: gone.rowCount ?? 0 };
}
