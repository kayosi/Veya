import { createHmac } from "node:crypto";
import {
  CALL_MAX_UNANSWERED_PER_HOUR,
  CALL_RING_SECONDS,
  type CallDto,
  type CallEndReason,
  type IceServersDto,
  type SignalData,
} from "@veya/shared";
import { sql } from "drizzle-orm";
import type { AppContext } from "../../lib/context";
import { AppError } from "../../lib/errors";
import { assertAllowed } from "../safety/restrictions";
import { cardsFor } from "./core";
import type { TalkService } from "./service";

const MAX_CALLS_PER_HOUR = 20;

interface CallRow {
  id: string;
  conversation_id: string;
  caller_id: string;
  callee_id: string;
  status: "ringing" | "active" | "ended";
  end_reason: CallEndReason | null;
  created_at: Date;
  answered_at: Date | null;
  connected_at: Date | null;
  ended_at: Date | null;
  [k: string]: unknown;
}

/** coturn "use-auth-secret": username = expiry:userId, credential = base64(HMAC-SHA1(secret, username)). */
export function turnCredentials(secret: string, userId: string, ttl: number, now = Date.now()) {
  const username = `${Math.floor(now / 1000) + ttl}:${userId}`;
  return { username, credential: createHmac("sha1", secret).update(username).digest("base64") };
}

export function createCallService(ctx: AppContext, talk: TalkService) {
  const { db, hub, env } = ctx;
  const ringTimers = new Map<string, NodeJS.Timeout>();
  const graceTimers = new Map<string, NodeJS.Timeout>(); // `${callId}:${userId}`

  const clearTimers = (callId: string) => {
    const t = ringTimers.get(callId);
    if (t) clearTimeout(t);
    ringTimers.delete(callId);
    for (const [k, v] of graceTimers)
      if (k.startsWith(callId)) {
        clearTimeout(v);
        graceTimers.delete(k);
      }
  };

  async function toDto(row: CallRow, viewer: string): Promise<CallDto> {
    const otherId = row.caller_id === viewer ? row.callee_id : row.caller_id;
    const card = (await cardsFor(db, [otherId])).get(otherId);
    const incoming = row.callee_id === viewer;
    const duration =
      row.connected_at && row.ended_at
        ? Math.max(0, Math.round((+new Date(row.ended_at) - +new Date(row.connected_at)) / 1000))
        : null;
    return {
      id: row.id,
      conversationId: row.conversation_id,
      direction: incoming ? "incoming" : "outgoing",
      person: card
        ? { username: card.username, displayName: card.displayName, avatarUrl: card.avatarUrl }
        : { username: "", displayName: "VEYA member", avatarUrl: null },
      status: row.status,
      endReason: row.end_reason,
      createdAt: new Date(row.created_at).toISOString(),
      answeredAt: row.answered_at ? new Date(row.answered_at).toISOString() : null,
      endedAt: row.ended_at ? new Date(row.ended_at).toISOString() : null,
      durationSeconds: duration,
      missed:
        incoming &&
        row.status === "ended" &&
        (row.end_reason === "missed" ||
          row.end_reason === "cancelled" ||
          row.end_reason === "busy"),
    };
  }

  /** Ends a call exactly once. Returns false if somebody else already ended it. */
  async function finish(
    callId: string,
    reason: CallEndReason,
    by: string | null,
  ): Promise<boolean> {
    const r = await db.execute<CallRow>(sql`
      update calls set status = 'ended', end_reason = ${reason}, ended_by = ${by}, ended_at = now()
      where id = ${callId} and status <> 'ended' returning *`);
    clearTimers(callId);
    const row = r.rows[0];
    if (!row) return false;
    for (const uid of [row.caller_id, row.callee_id])
      hub.send(uid, { type: "call.ended", callId, reason });
    return true;
  }

  const armRing = (callId: string, ms = CALL_RING_SECONDS * 1000) => {
    const t = setTimeout(() => {
      void finish(callId, "missed", null).catch((e) => ctx.log.error({ err: e }, "ring timeout"));
    }, ms);
    t.unref();
    ringTimers.set(callId, t);
  };

  const armGrace = (callId: string, userId: string, reason: CallEndReason, ms?: number) => {
    const key = `${callId}:${userId}`;
    if (graceTimers.has(key)) return;
    const t = setTimeout(
      () => {
        graceTimers.delete(key);
        if (hub.isOnline(userId)) return;
        void finish(callId, reason, null).catch((e) => ctx.log.error({ err: e }, "grace timeout"));
      },
      ms ?? env.CALL_PEER_GRACE_SECONDS * 1000,
    );
    t.unref();
    graceTimers.set(key, t);
  };

  /** Marks ringing calls whose timer was lost (restart, crash) as missed. */
  async function sweep(): Promise<void> {
    await db.execute(sql`
      update calls set status = 'ended', end_reason = 'missed', ended_at = now()
      where status = 'ringing' and created_at < now() - make_interval(secs => ${CALL_RING_SECONDS + 5})`);
  }

  async function liveFor(userId: string): Promise<CallRow[]> {
    const r = await db.execute<CallRow>(
      sql`select * from calls where status <> 'ended' and (caller_id = ${userId} or callee_id = ${userId})`,
    );
    return r.rows;
  }

  hub.onOffline((userId) => {
    void liveFor(userId)
      .then((rows) => {
        for (const c of rows) {
          if (c.status === "active") armGrace(c.id, userId, "network");
          else if (c.caller_id === userId) armGrace(c.id, userId, "cancelled");
        }
      })
      .catch((e) => ctx.log.error({ err: e }, "offline handler"));
  });
  hub.onOnline((userId) => {
    for (const [k, t] of graceTimers)
      if (k.endsWith(`:${userId}`)) {
        clearTimeout(t);
        graceTimers.delete(k);
      }
  });

  /** Run once at boot: finish what a restart left half-way, and re-arm timers for what is still live. */
  async function recover(): Promise<void> {
    await sweep();
    const r = await db.execute<CallRow>(sql`select * from calls where status <> 'ended'`);
    for (const c of r.rows) {
      if (c.status === "ringing") {
        const left = CALL_RING_SECONDS * 1000 - (Date.now() - +new Date(c.created_at));
        armRing(c.id, Math.max(1000, left));
      } else {
        for (const u of [c.caller_id, c.callee_id])
          if (!hub.isOnline(u)) armGrace(c.id, u, "network");
      }
    }
  }

  async function start(me: string, conversationId: string): Promise<CallDto> {
    await assertAllowed(db, me, "calls");
    const c = await talk.load(me, conversationId);
    if (c.conv.kind !== "direct" || !c.otherId)
      throw new AppError("VALIDATION_ERROR", "Live calls are one-to-one for now.");
    if (!c.conv.established)
      throw new AppError(
        "FORBIDDEN",
        "You can call once they've replied or accepted your invitation.",
      );
    const callee = c.otherId;
    await sweep();

    type Outcome = { kind: "busy" } | { kind: "ok"; row: CallRow };
    const outcome: Outcome = await db.transaction(async (tx) => {
      const [a, b] = [me, callee].sort() as [string, string];
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${a}, 1)), pg_advisory_xact_lock(hashtextextended(${b}, 1))`,
      );
      const mine = await tx.execute(
        sql`select 1 from calls where status <> 'ended' and (caller_id = ${me} or callee_id = ${me}) limit 1`,
      );
      if (mine.rows.length) throw new AppError("CONFLICT", "You're already in a call.");
      const hourly = await tx.execute<{ total: number; unanswered: number }>(sql`
        select count(*)::int as total,
               count(*) filter (where callee_id = ${callee} and answered_at is null)::int as unanswered
        from calls where caller_id = ${me} and created_at > now() - interval '1 hour'`);
      const h = hourly.rows[0];
      if (
        (h?.unanswered ?? 0) >= CALL_MAX_UNANSWERED_PER_HOUR ||
        (h?.total ?? 0) >= MAX_CALLS_PER_HOUR
      )
        throw new AppError(
          "RATE_LIMITED",
          "They haven't picked up. Try again a bit later, or send a voice message.",
        );
      const theirs = await tx.execute(
        sql`select 1 from calls where status <> 'ended' and (caller_id = ${callee} or callee_id = ${callee}) limit 1`,
      );
      if (theirs.rows.length) {
        await tx.execute(sql`
          insert into calls (conversation_id, caller_id, callee_id, status, end_reason, ended_at)
          values (${conversationId}, ${me}, ${callee}, 'ended', 'busy', now())`);
        return { kind: "busy" };
      }
      const ins = await tx.execute<CallRow>(sql`
        insert into calls (conversation_id, caller_id, callee_id) values (${conversationId}, ${me}, ${callee}) returning *`);
      return { kind: "ok", row: ins.rows[0] as CallRow };
    });
    if (outcome.kind === "busy")
      throw new AppError("CONFLICT", "They're on another call right now.");
    armRing(outcome.row.id);
    hub.send(callee, { type: "call.incoming", call: await toDto(outcome.row, callee) });
    return toDto(outcome.row, me);
  }

  async function get(me: string, callId: string): Promise<CallRow> {
    if (!/^[0-9a-f-]{36}$/.test(callId))
      throw new AppError("NOT_FOUND", "That call doesn't exist.");
    const r = await db.execute<CallRow>(
      sql`select * from calls where id = ${callId} and (caller_id = ${me} or callee_id = ${me})`,
    );
    const row = r.rows[0];
    if (!row) throw new AppError("NOT_FOUND", "That call doesn't exist.");
    return row;
  }

  async function accept(me: string, callId: string): Promise<CallDto> {
    await sweep();
    const row = await get(me, callId);
    if (row.callee_id !== me)
      throw new AppError("FORBIDDEN", "Only the person being called can answer.");
    const u = await db.execute<CallRow>(sql`
      update calls set status = 'active', answered_at = now()
      where id = ${callId} and status = 'ringing' returning *`);
    if (!u.rows[0]) throw new AppError("CONFLICT", "This call has ended.");
    const t = ringTimers.get(callId);
    if (t) clearTimeout(t);
    ringTimers.delete(callId);
    hub.send(row.caller_id, { type: "call.accepted", callId });
    return toDto(u.rows[0], me);
  }

  async function end(
    me: string,
    callId: string,
    intent: "end" | "decline" | "cancel",
  ): Promise<CallDto> {
    const row = await get(me, callId);
    let reason: CallEndReason;
    if (row.status === "ended") return toDto(row, me);
    if (row.status === "active") {
      if (intent === "decline" || intent === "cancel")
        throw new AppError("CONFLICT", "This call is already in progress.");
      reason = "completed";
    } else if (row.callee_id === me) {
      if (intent === "cancel") throw new AppError("FORBIDDEN", "Only the caller can cancel.");
      reason = "declined";
    } else {
      if (intent === "decline")
        throw new AppError("FORBIDDEN", "Only the person being called can decline.");
      reason = "cancelled";
    }
    await finish(callId, reason, me);
    return toDto(await get(me, callId), me);
  }

  async function signal(me: string, callId: string, data: SignalData): Promise<void> {
    const row = await get(me, callId);
    if (row.status === "ended") throw new AppError("CONFLICT", "This call has ended.");
    const peer = row.caller_id === me ? row.callee_id : row.caller_id;
    hub.send(peer, { type: "call.signal", callId, data });
  }

  async function report(
    me: string,
    callId: string,
    state: "connected" | "reconnecting" | "reconnected",
  ) {
    const row = await get(me, callId);
    if (row.status !== "active") throw new AppError("CONFLICT", "This call isn't active.");
    if (state === "connected")
      await db.execute(
        sql`update calls set connected_at = coalesce(connected_at, now()) where id = ${callId}`,
      );
    const peer = row.caller_id === me ? row.callee_id : row.caller_id;
    hub.send(peer, { type: "call.peer", callId, state });
  }

  async function history(me: string, cursor: string | undefined, limit: number) {
    await sweep();
    let after: { at: string; id: string } | null = null;
    if (cursor) {
      try {
        after = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
        if (!after || Number.isNaN(Date.parse(after.at)) || !/^[0-9a-f-]{36}$/.test(after.id))
          throw new Error();
      } catch {
        throw new AppError("VALIDATION_ERROR", "The request is invalid.", [
          { path: "cursor", message: "Invalid cursor." },
        ]);
      }
    }
    const r = await db.execute<CallRow>(sql`
      select c.* from calls c
      where (c.caller_id = ${me} or c.callee_id = ${me})
        and not exists (select 1 from blocks b where (b.blocker_id = ${me} and b.blocked_id in (c.caller_id, c.callee_id))
                                                  or (b.blocked_id = ${me} and b.blocker_id in (c.caller_id, c.callee_id)))
        ${after ? sql`and (c.created_at, c.id) < (${after.at}::timestamptz, ${after.id}::uuid)` : sql``}
      order by c.created_at desc, c.id desc limit ${limit + 1}`);
    const page = r.rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      calls: await Promise.all(page.map((x) => toDto(x, me))),
      nextCursor:
        r.rows.length > limit && last
          ? Buffer.from(
              JSON.stringify({ at: new Date(last.created_at).toISOString(), id: last.id }),
            ).toString("base64url")
          : null,
    };
  }

  async function active(me: string): Promise<CallDto | null> {
    await sweep();
    const [row] = await liveFor(me);
    return row ? toDto(row, me) : null;
  }

  function iceServers(me: string): IceServersDto {
    const servers: IceServersDto["iceServers"] = [];
    const split = (v?: string) =>
      (v ?? "")
        .split(",")
        .map((x) => x.trim())
        .filter(Boolean);
    const stun = split(env.STUN_URLS);
    if (stun.length) servers.push({ urls: stun });
    const turn = split(env.TURN_URLS);
    if (turn.length && env.TURN_SECRET)
      servers.push({ urls: turn, ...turnCredentials(env.TURN_SECRET, me, env.TURN_TTL_SECONDS) });
    return { iceServers: servers, ttl: env.TURN_TTL_SECONDS };
  }

  /** Blocking ends any live call between the two people at once. */
  async function endBetween(a: string, b: string): Promise<void> {
    const r = await db.execute<{ id: string }>(sql`
      select id from calls where status <> 'ended'
        and ((caller_id = ${a} and callee_id = ${b}) or (caller_id = ${b} and callee_id = ${a}))`);
    for (const c of r.rows) await finish(c.id, "failed", null);
  }

  function shutdown() {
    for (const t of ringTimers.values()) clearTimeout(t);
    for (const t of graceTimers.values()) clearTimeout(t);
    ringTimers.clear();
    graceTimers.clear();
  }

  return {
    start,
    accept,
    end,
    signal,
    report,
    history,
    active,
    iceServers,
    endBetween,
    recover,
    shutdown,
    finish,
  };
}
export type CallService = ReturnType<typeof createCallService>;
