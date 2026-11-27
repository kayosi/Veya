import { randomUUID } from "node:crypto";
import {
  type ConversationDetail,
  type ConversationSummary,
  MAX_VOICE_MESSAGE_SECONDS,
  type MemberDto,
  type MessageDto,
  type ServerEvent,
  UNESTABLISHED_MESSAGE_CAP,
} from "@veya/shared";
import { sql } from "drizzle-orm";
import type { AppContext } from "../../lib/context";
import { AppError } from "../../lib/errors";
import { processVoiceIntro } from "../../lib/media";
import { fetchSavedMusicalAudio } from "../../lib/voice-engine";
import { notifierFor } from "../notifications/notifier";
import { assertAllowed } from "../safety/restrictions";
import type { UserService } from "../users/service";
import { type ContactPolicy, contactAllowed } from "../users/visibility";
import { type Card, cardsFor, type MessageRow, messageDto, otherOf } from "./core";
import { ensureDirectConversation } from "./direct";

const NOT_FOUND = () => new AppError("NOT_FOUND", "That conversation doesn't exist.");

interface Ctx {
  conv: {
    id: string;
    kind: "direct" | "group";
    title: string | null;
    direct_key: string | null;
    established: boolean;
    last_message_at: Date;
  };
  me: {
    role: "owner" | "admin" | "member";
    status: "active" | "invited";
    joined_seq: number;
    cleared_seq: number;
    last_read_seq: number;
    muted: boolean;
    archived: boolean;
    invited_by: string | null;
  };
  /** Direct chats: the other person. */
  otherId: string | null;
}

type SendContent =
  | { kind: "text"; body: string }
  | { kind: "voice"; data: Buffer; seconds: number; voiceKind: "natural" | "musical" };

export function createTalkService(ctx: AppContext, users: UserService) {
  const { db, hub, storage } = ctx;
  const notifier = notifierFor(ctx);

  /**
   * Loads the conversation as seen by `me`. Anything that is not (or no longer) available to this person —
   * not a member, a direct chat with a blocked or deleted account — is simply "not found".
   */
  async function load(me: string, id: string, allowInvited = false): Promise<Ctx> {
    if (!/^[0-9a-f-]{36}$/.test(id)) throw NOT_FOUND();
    const res = await db.execute<Ctx["conv"] & Ctx["me"]>(sql`
      select c.id, c.kind, c.title, c.direct_key, c.established, c.last_message_at,
             m.role, m.status, m.joined_seq::float8 as joined_seq, m.cleared_seq::float8 as cleared_seq,
             m.last_read_seq::float8 as last_read_seq, m.muted, m.archived, m.invited_by
      from conversations c join conversation_members m on m.conversation_id = c.id
      where c.id = ${id} and m.user_id = ${me} and m.status in ('active', 'invited')`);
    const r = res.rows[0];
    if (!r) throw NOT_FOUND();
    if (r.status === "invited" && !allowInvited) throw NOT_FOUND();
    const conv = {
      id: r.id,
      kind: r.kind,
      title: r.title,
      direct_key: r.direct_key,
      established: r.established,
      last_message_at: r.last_message_at,
    };
    const mine = {
      role: r.role,
      status: r.status,
      joined_seq: Number(r.joined_seq),
      cleared_seq: Number(r.cleared_seq),
      last_read_seq: Number(r.last_read_seq),
      muted: r.muted,
      archived: r.archived,
      invited_by: r.invited_by,
    };
    let otherId: string | null = null;
    if (conv.kind === "direct") {
      otherId = otherOf(conv.direct_key as string, me);
      const st = await db.execute<{ status: string; blocked: boolean }>(sql`
        select u.status, exists(select 1 from blocks b where (b.blocker_id = ${me} and b.blocked_id = u.id)
                                 or (b.blocker_id = u.id and b.blocked_id = ${me})) as blocked
        from users u where u.id = ${otherId}`);
      const o = st.rows[0];
      if (o?.status !== "active" || o.blocked) throw NOT_FOUND();
    }
    return { conv, me: mine, otherId };
  }

  const visibleFrom = (c: Ctx) => Math.max(c.me.joined_seq, c.me.cleared_seq);

  async function activeMemberIds(conversationId: string): Promise<string[]> {
    const r = await db.execute<{ user_id: string }>(
      sql`select user_id from conversation_members where conversation_id = ${conversationId} and status = 'active'`,
    );
    return r.rows.map((x) => x.user_id);
  }

  /** Mutual read receipts: shown only if BOTH people have them on. */
  async function receiptsMutual(a: string, b: string): Promise<boolean> {
    const r = await db.execute<{ n: number }>(
      sql`select count(*)::int as n from user_preferences where user_id in (${a}, ${b}) and send_read_receipts`,
    );
    return (r.rows[0]?.n ?? 0) === 2;
  }

  // ── Starting a conversation ─────────────────────────────────────────────
  async function startDirect(me: string, username: string): Promise<ConversationDetail> {
    const row = await users.findByUsername(username);
    if (!row || row.p.userId === me) throw NOT_FOUND();
    const other = row.p.userId;
    const rel = await users.relation(me, other);
    if (
      row.status !== "active" ||
      !row.p.onboardingCompletedAt ||
      rel.blockedByViewer ||
      rel.blockedByTarget
    )
      throw NOT_FOUND();
    const existing = await db.execute<{ id: string }>(
      sql`select id from conversations where direct_key = ${[me, other].sort().join(":")}`,
    );
    let id = existing.rows[0]?.id;
    if (!id) {
      const accepted = await db.execute(sql`
        select 1 from invitations where status = 'accepted'
          and ((sender_id = ${me} and recipient_id = ${other}) or (sender_id = ${other} and recipient_id = ${me})) limit 1`);
      if (
        !contactAllowed(row.prefs.whoCanMessage as ContactPolicy, rel) &&
        accepted.rows.length === 0
      )
        throw new AppError(
          "FORBIDDEN",
          "This person isn't taking messages from people they don't follow.",
        );
      id = await ensureDirectConversation(db, me, other, accepted.rows.length > 0);
    }
    return detail(me, id);
  }

  // ── Listing ─────────────────────────────────────────────────────────────
  type ListRow = {
    id: string;
    kind: "direct" | "group";
    title: string | null;
    direct_key: string | null;
    established: boolean;
    last_message_at: Date;
    status: "active" | "invited";
    muted: boolean;
    archived: boolean;
    member_count: number;
    unread: number;
    lm_id: string | null;
    lm_kind: "text" | "voice" | null;
    lm_body: string | null;
    lm_voice_kind: "natural" | "musical" | null;
    lm_sender: string | null;
    lm_deleted: boolean | null;
    lm_at: Date | null;
  };

  async function list(
    me: string,
    box: "active" | "archived",
    cursor: string | undefined,
    limit: number,
  ): Promise<{ conversations: ConversationSummary[]; nextCursor: string | null }> {
    let after: { at: string; id: string } | null = null;
    if (cursor) {
      try {
        const v = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as {
          at: string;
          id: string;
        };
        if (Number.isNaN(Date.parse(v.at)) || !/^[0-9a-f-]{36}$/.test(v.id)) throw new Error();
        after = v;
      } catch {
        throw new AppError("VALIDATION_ERROR", "The request is invalid.", [
          { path: "cursor", message: "Invalid cursor." },
        ]);
      }
    }
    const rows = await db.execute<ListRow>(sql`
      select c.id, c.kind, c.title, c.direct_key, c.established, c.last_message_at, m.status, m.muted, m.archived,
        (select count(*)::int from conversation_members x where x.conversation_id = c.id and x.status = 'active') as member_count,
        case when m.status = 'active' then (
          select count(*)::int from messages g
          where g.conversation_id = c.id and g.seq > greatest(m.joined_seq, m.cleared_seq, m.last_read_seq)
            and g.sender_id <> ${me} and g.deleted_at is null
            and not exists (select 1 from message_hides h where h.message_id = g.id and h.user_id = ${me})
        ) else 0 end as unread,
        lm.id as lm_id, lm.kind as lm_kind, lm.body as lm_body, lm.voice_kind as lm_voice_kind,
        lm.sender_id as lm_sender, (lm.deleted_at is not null) as lm_deleted, lm.created_at as lm_at
      from conversation_members m
      join conversations c on c.id = m.conversation_id
      left join lateral (
        select g.* from messages g
        where m.status = 'active' and g.conversation_id = c.id and g.seq > greatest(m.joined_seq, m.cleared_seq)
          and not exists (select 1 from message_hides h where h.message_id = g.id and h.user_id = ${me})
        order by g.seq desc limit 1) lm on true
      where m.user_id = ${me} and m.status in ('active', 'invited')
        and (m.archived = ${box === "archived"} or m.status = 'invited' and ${box === "active"})
        and (c.kind = 'group' or exists (
          select 1 from conversation_members o join users ou on ou.id = o.user_id
          where o.conversation_id = c.id and o.user_id <> ${me} and ou.status = 'active'
            and not exists (select 1 from blocks b where (b.blocker_id = ${me} and b.blocked_id = o.user_id)
                                                      or (b.blocker_id = o.user_id and b.blocked_id = ${me}))))
        ${after ? sql`and (c.last_message_at, c.id) < (${after.at}::timestamptz, ${after.id}::uuid)` : sql``}
      order by c.last_message_at desc, c.id desc
      limit ${limit + 1}`);
    const page = rows.rows.slice(0, limit);
    const others = page
      .filter((r) => r.kind === "direct")
      .map((r) => otherOf(r.direct_key as string, me));
    const cards = await cardsFor(db, others);
    const conversations = page.map((r): ConversationSummary => {
      const person =
        r.kind === "direct" ? (cards.get(otherOf(r.direct_key as string, me)) ?? null) : null;
      return {
        id: r.id,
        kind: r.kind,
        title: r.kind === "group" ? (r.title as string) : (person?.displayName ?? "VEYA member"),
        person: person
          ? {
              username: person.username,
              displayName: person.displayName,
              avatarUrl: person.avatarUrl,
            }
          : null,
        memberCount: r.member_count,
        lastMessage: r.lm_id
          ? {
              kind: r.lm_kind as "text" | "voice",
              snippet:
                r.lm_deleted || r.lm_kind === "voice" ? null : (r.lm_body ?? "").slice(0, 120),
              voiceKind: r.lm_deleted ? null : r.lm_voice_kind,
              at: new Date(r.lm_at as Date).toISOString(),
              fromMe: r.lm_sender === me,
              deleted: Boolean(r.lm_deleted),
            }
          : null,
        lastActivityAt: new Date(r.last_message_at).toISOString(),
        unread: Number(r.unread),
        muted: r.muted,
        archived: r.archived,
        established: r.established,
        invited: r.status === "invited",
      };
    });
    const last = page[page.length - 1];
    return {
      conversations,
      nextCursor:
        rows.rows.length > limit && last
          ? Buffer.from(
              JSON.stringify({ at: new Date(last.last_message_at).toISOString(), id: last.id }),
            ).toString("base64url")
          : null,
    };
  }

  async function detail(me: string, id: string): Promise<ConversationDetail> {
    const c = await load(me, id, true);
    const [summary] = (await listOne(me, id)) as [ConversationSummary];
    const memberRows = await db.execute<{
      user_id: string;
      role: MemberDto["role"];
      status: MemberDto["status"];
    }>(sql`
      select user_id, role, status from conversation_members
      where conversation_id = ${id} and status in ('active', 'invited')
      order by case role when 'owner' then 0 when 'admin' then 1 else 2 end, created_at`);
    const cards = await cardsFor(db, [
      ...memberRows.rows.map((r) => r.user_id),
      ...(c.me.invited_by ? [c.me.invited_by] : []),
    ]);
    const members: MemberDto[] = memberRows.rows.flatMap((r) => {
      const p = cards.get(r.user_id);
      return p
        ? [
            {
              person: { username: p.username, displayName: p.displayName, avatarUrl: p.avatarUrl },
              role: r.role,
              status: r.status,
            },
          ]
        : [];
    });
    const inviter = c.me.invited_by ? cards.get(c.me.invited_by) : undefined;
    let readReceipts = false;
    if (c.otherId) readReceipts = await receiptsMutual(me, c.otherId);
    return {
      ...summary,
      role: c.me.role,
      members,
      invitedBy: inviter
        ? {
            username: inviter.username,
            displayName: inviter.displayName,
            avatarUrl: inviter.avatarUrl,
          }
        : null,
      canCall: c.conv.kind === "direct" && c.conv.established && c.me.status === "active",
      readReceipts,
    };
  }

  async function listOne(me: string, id: string): Promise<ConversationSummary[]> {
    // Reuse the list query for one conversation by scanning both boxes' first page cheaply.
    for (const box of ["active", "archived"] as const) {
      let cursor: string | undefined;
      for (let i = 0; i < 50; i++) {
        const p = await list(me, box, cursor, 50);
        const hit = p.conversations.find((x) => x.id === id);
        if (hit) return [hit];
        if (!p.nextCursor) break;
        cursor = p.nextCursor;
      }
    }
    throw NOT_FOUND();
  }

  // ── Messages: reading ───────────────────────────────────────────────────
  async function history(
    me: string,
    id: string,
    q: { before?: number; after?: number; limit: number },
  ): Promise<{ messages: MessageDto[]; hasMore: boolean }> {
    const c = await load(me, id);
    const from = visibleFrom(c);
    const desc = q.after === undefined;
    const rows = await db.execute<MessageRow>(sql`
      select g.* from messages g
      where g.conversation_id = ${id} and g.seq > ${from}
        ${q.before !== undefined ? sql`and g.seq < ${q.before}` : sql``}
        ${q.after !== undefined ? sql`and g.seq > ${q.after}` : sql``}
        and not exists (select 1 from message_hides h where h.message_id = g.id and h.user_id = ${me})
      order by g.seq ${desc ? sql`desc` : sql`asc`}
      limit ${q.limit + 1}`);
    const hasMore = rows.rows.length > q.limit;
    let page = rows.rows.slice(0, q.limit);
    if (desc) page = page.reverse();
    const dtos = await toDtos(me, c, page);
    return { messages: dtos, hasMore };
  }

  async function toDtos(me: string, c: Ctx, rows: MessageRow[]): Promise<MessageDto[]> {
    const cards = await cardsFor(
      db,
      rows.map((r) => r.sender_id),
    );
    let otherRead: number | null = null;
    if (c.otherId && (await receiptsMutual(me, c.otherId))) {
      const r = await db.execute<{ s: number }>(
        sql`select last_read_seq::float8 as s from conversation_members where conversation_id = ${c.conv.id} and user_id = ${c.otherId}`,
      );
      otherRead = Number(r.rows[0]?.s ?? 0);
    }
    return rows.flatMap((r) => {
      const sender = cards.get(r.sender_id);
      if (!sender) return [];
      const read = r.sender_id === me && otherRead !== null ? otherRead >= Number(r.seq) : null;
      return [messageDto(r, me, sender, read)];
    });
  }

  // ── Messages: sending ───────────────────────────────────────────────────
  /** Direct-chat sending rules, shared by text and voice. Throws; writes nothing. */
  async function checkMaySend(me: string, c: Ctx): Promise<void> {
    await assertAllowed(db, me, "messaging");
    if (c.me.status !== "active") throw NOT_FOUND();
    if (c.conv.kind !== "direct" || c.conv.established) return;
    const otherId = c.otherId as string;
    const other = await db.execute<{ who: ContactPolicy }>(
      sql`select who_can_message as who from user_preferences where user_id = ${otherId}`,
    );
    const rel = await users.relation(me, otherId);
    const accepted = await db.execute(sql`
      select 1 from invitations where status = 'accepted'
        and ((sender_id = ${me} and recipient_id = ${otherId}) or (sender_id = ${otherId} and recipient_id = ${me})) limit 1`);
    const theyWrote = await db.execute(
      sql`select 1 from messages where conversation_id = ${c.conv.id} and sender_id = ${otherId} limit 1`,
    );
    if (theyWrote.rows.length > 0) return; // they have replied: the conversation is now mutual
    if (accepted.rows.length === 0 && !contactAllowed(other.rows[0]?.who ?? "following", rel))
      throw new AppError(
        "FORBIDDEN",
        "This person isn't taking messages from people they don't follow.",
      );
    const sent = await db.execute<{ n: number }>(
      sql`select count(*)::int as n from messages where conversation_id = ${c.conv.id} and sender_id = ${me}`,
    );
    if ((sent.rows[0]?.n ?? 0) >= UNESTABLISHED_MESSAGE_CAP)
      throw new AppError(
        "RATE_LIMITED",
        "You've sent a few messages already. Wait for them to reply before sending more.",
      );
  }

  async function postMessage(
    me: string,
    id: string,
    clientId: string,
    content: SendContent,
    messageId: string = randomUUID(),
    voiceKey: string | null = null,
  ): Promise<MessageDto> {
    const c = await load(me, id);
    await checkMaySend(me, c);
    let established = false;
    const inserted = await db.transaction(async (tx) => {
      const ins = await tx.execute<MessageRow>(sql`
        insert into messages (id, conversation_id, sender_id, kind, body, voice_key, voice_seconds, voice_kind, client_id)
        values (${messageId}, ${id}, ${me}, ${content.kind},
                ${content.kind === "text" ? content.body : null}, ${voiceKey},
                ${content.kind === "voice" ? content.seconds : null},
                ${content.kind === "voice" ? content.voiceKind : null}, ${clientId})
        on conflict (conversation_id, sender_id, client_id) where client_id is not null do nothing
        returning *`);
      const row = ins.rows[0];
      if (!row) return null;
      await tx.execute(
        sql`update conversations set last_message_at = now(), updated_at = now() where id = ${id}`,
      );
      await tx.execute(sql`
        update conversation_members set last_read_seq = ${Number(row.seq)}, updated_at = now()
        where conversation_id = ${id} and user_id = ${me}`);
      // A new message brings an archived conversation back for the others.
      await tx.execute(sql`
        update conversation_members set archived = false, updated_at = now()
        where conversation_id = ${id} and user_id <> ${me} and status = 'active' and archived`);
      let nowEstablished = false;
      if (c.conv.kind === "direct" && !c.conv.established) {
        const up = await tx.execute(sql`
          update conversations set established = true
          where id = ${id} and not established
            and exists (select 1 from messages where conversation_id = ${id} and sender_id <> ${me})`);
        nowEstablished = (up.rowCount ?? 0) > 0;
      }
      established = nowEstablished;
      return row;
    });
    if (!inserted) {
      // Same clientId again: a retry. Return the original, create nothing.
      if (voiceKey) await storage.delete(voiceKey);
      const prior = await db.execute<MessageRow>(
        sql`select * from messages where conversation_id = ${id} and sender_id = ${me} and client_id = ${clientId}`,
      );
      const [dto] = await toDtos(me, c, [prior.rows[0] as MessageRow]);
      return dto as MessageDto;
    }
    const members = await activeMemberIds(id);
    // Calls become available to both people at this moment: tell every open screen.
    if (established) hub.sendMany(members, { type: "conversation.updated", conversationId: id });
    const cards = await cardsFor(db, [me]);
    for (const uid of members) {
      const read = null;
      hub.send(uid, {
        type: "message.new",
        message: messageDto(inserted, uid, cards.get(me) as Card, read),
      });
    }
    // One notification line per conversation while unread; muted conversations stay quiet.
    const loud = await db.execute<{ user_id: string }>(sql`
      select user_id from conversation_members
      where conversation_id = ${id} and status = 'active' and user_id <> ${me} and not muted`);
    for (const m of loud.rows)
      await notifier.notify({
        userId: m.user_id,
        kind: "message",
        actorId: me,
        conversationId: id,
        dedupeKey: `msg:${id}`,
        data: { voice: voiceKey !== null },
      });
    const [dto] = await toDtos(me, c, [inserted]);
    return dto as MessageDto;
  }

  const sendText = (me: string, id: string, body: string, clientId: string) =>
    postMessage(me, id, clientId, { kind: "text", body });

  async function dedupe(me: string, id: string, clientId: string): Promise<MessageDto | null> {
    const c = await load(me, id);
    const prior = await db.execute<MessageRow>(
      sql`select * from messages where conversation_id = ${id} and sender_id = ${me} and client_id = ${clientId}`,
    );
    if (!prior.rows[0]) return null;
    const [dto] = await toDtos(me, c, [prior.rows[0]]);
    return dto ?? null;
  }

  async function sendVoice(
    me: string,
    id: string,
    raw: Buffer,
    clientId: string,
    voiceKind: "natural" | "musical",
  ): Promise<MessageDto> {
    const c = await load(me, id);
    await checkMaySend(me, c); // cheap checks before any audio work
    const prior = await dedupe(me, id, clientId);
    if (prior) return prior;
    const { data, seconds } = await processVoiceIntro(raw, MAX_VOICE_MESSAGE_SECONDS);
    const messageId = randomUUID();
    const key = `messages/${id}/${messageId}.mp3`;
    await storage.put(key, data);
    try {
      return await postMessage(
        me,
        id,
        clientId,
        { kind: "voice", data, seconds, voiceKind },
        messageId,
        key,
      );
    } catch (err) {
      await storage.delete(key);
      throw err;
    }
  }

  /** Uploaded audio is always natural. Only the voice studio's saved results can be musical. */
  const sendUploadedVoice = (me: string, id: string, raw: Buffer, clientId: string) =>
    sendVoice(me, id, raw, clientId, "natural");

  async function sendSavedMusical(me: string, id: string, savedId: string, clientId: string) {
    const c = await load(me, id);
    await checkMaySend(me, c);
    const prior = await dedupe(me, id, clientId);
    if (prior) return prior;
    const raw = await fetchSavedMusicalAudio(ctx.env, me, savedId);
    return sendVoice(me, id, raw, clientId, "musical");
  }

  // ── Read state, controls, deletion ──────────────────────────────────────
  async function markRead(me: string, id: string, upToSeq?: number): Promise<void> {
    const c = await load(me, id);
    const top = await db.execute<{ s: number }>(
      sql`select coalesce(max(seq), 0)::float8 as s from messages where conversation_id = ${id}`,
    );
    const target = Math.min(upToSeq ?? Number.MAX_SAFE_INTEGER, Number(top.rows[0]?.s ?? 0));
    if (target <= c.me.last_read_seq) return;
    await db.execute(sql`
      update conversation_members set last_read_seq = ${target}, updated_at = now()
      where conversation_id = ${id} and user_id = ${me} and last_read_seq < ${target}`);
    const mine = await cardsFor(db, [me]);
    if (c.otherId && (await receiptsMutual(me, c.otherId))) {
      hub.send(c.otherId, {
        type: "conversation.read",
        conversationId: id,
        byUsername: (mine.get(me) as Card).username,
        upToSeq: target,
      });
    }
    hub.send(me, { type: "conversation.updated", conversationId: id });
    await notifier.readConversation(me, id);
  }

  async function updateSettings(
    me: string,
    id: string,
    patch: { muted?: boolean; archived?: boolean },
  ): Promise<void> {
    await load(me, id);
    if (patch.muted !== undefined)
      await db.execute(
        sql`update conversation_members set muted = ${patch.muted}, updated_at = now() where conversation_id = ${id} and user_id = ${me}`,
      );
    if (patch.archived !== undefined)
      await db.execute(
        sql`update conversation_members set archived = ${patch.archived}, updated_at = now() where conversation_id = ${id} and user_id = ${me}`,
      );
    hub.send(me, { type: "conversation.updated", conversationId: id });
  }

  /** "Clear conversation": hides everything so far, for this person only. */
  async function clear(me: string, id: string): Promise<void> {
    await load(me, id);
    await db.execute(sql`
      update conversation_members set
        cleared_seq = coalesce((select max(seq) from messages where conversation_id = ${id}), 0),
        last_read_seq = greatest(last_read_seq, coalesce((select max(seq) from messages where conversation_id = ${id}), 0)),
        updated_at = now()
      where conversation_id = ${id} and user_id = ${me}`);
    hub.send(me, { type: "conversation.updated", conversationId: id });
  }

  async function deleteMessage(
    me: string,
    messageId: string,
    scope: "me" | "everyone",
  ): Promise<void> {
    if (!/^[0-9a-f-]{36}$/.test(messageId))
      throw new AppError("NOT_FOUND", "That message doesn't exist.");
    const r = await db.execute<MessageRow>(sql`select * from messages where id = ${messageId}`);
    const m = r.rows[0];
    if (!m) throw new AppError("NOT_FOUND", "That message doesn't exist.");
    const c = await load(me, m.conversation_id).catch(() => {
      throw new AppError("NOT_FOUND", "That message doesn't exist.");
    });
    if (Number(m.seq) <= visibleFrom(c))
      throw new AppError("NOT_FOUND", "That message doesn't exist.");
    if (scope === "me") {
      await db.execute(
        sql`insert into message_hides (message_id, user_id) values (${messageId}, ${me}) on conflict do nothing`,
      );
      hub.send(me, { type: "conversation.updated", conversationId: c.conv.id });
      return;
    }
    let by: "sender" | "admin";
    if (m.sender_id === me) by = "sender";
    else if (c.conv.kind === "group" && (c.me.role === "owner" || c.me.role === "admin")) {
      const sr = await db.execute<{ role: string }>(
        sql`select role from conversation_members where conversation_id = ${c.conv.id} and user_id = ${m.sender_id}`,
      );
      const senderRole = sr.rows[0]?.role ?? "member";
      // An admin moderates members; only the owner can remove an admin's or their own... message.
      if (c.me.role === "admin" && senderRole !== "member")
        throw new AppError("FORBIDDEN", "You can't delete that message.");
      by = "admin";
    } else throw new AppError("FORBIDDEN", "You can only delete your own messages.");
    if (m.deleted_at) return;
    await db.execute(sql`
      update messages set deleted_at = now(), deleted_by = ${by}, body = null, voice_key = null,
        voice_seconds = null, voice_kind = null
      where id = ${messageId} and deleted_at is null`);
    if (m.voice_key) await storage.delete(m.voice_key);
    hub.sendMany(await activeMemberIds(c.conv.id), {
      type: "message.deleted",
      conversationId: c.conv.id,
      messageId,
      seq: Number(m.seq),
      by,
    } satisfies ServerEvent);
  }

  /** Audio bytes of a voice message, only for people who may currently see that message. */
  async function audio(me: string, messageId: string): Promise<Buffer> {
    const nf = () => new AppError("NOT_FOUND", "That recording doesn't exist.");
    if (!/^[0-9a-f-]{36}$/.test(messageId)) throw nf();
    const r = await db.execute<MessageRow>(sql`select * from messages where id = ${messageId}`);
    const m = r.rows[0];
    if (!m || m.deleted_at || !m.voice_key) throw nf();
    const c = await load(me, m.conversation_id).catch(() => {
      throw nf();
    });
    if (Number(m.seq) <= visibleFrom(c)) throw nf();
    const hidden = await db.execute(
      sql`select 1 from message_hides where message_id = ${messageId} and user_id = ${me}`,
    );
    if (hidden.rows.length) throw nf();
    const data = await storage.get(m.voice_key);
    if (!data) throw nf();
    return data;
  }

  return {
    load,
    activeMemberIds,
    startDirect,
    list,
    detail,
    history,
    sendText,
    sendUploadedVoice,
    sendSavedMusical,
    markRead,
    updateSettings,
    clear,
    deleteMessage,
    audio,
    receiptsMutual,
  };
}
export type TalkService = ReturnType<typeof createTalkService>;
