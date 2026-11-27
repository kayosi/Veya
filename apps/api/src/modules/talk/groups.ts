import { MAX_GROUP_MEMBERS } from "@veya/shared";
import { sql } from "drizzle-orm";
import type { AppContext } from "../../lib/context";
import { AppError } from "../../lib/errors";
import { notifierFor } from "../notifications/notifier";
import { assertAllowed } from "../safety/restrictions";
import type { UserService } from "../users/service";
import { type ContactPolicy, contactAllowed } from "../users/visibility";
import type { TalkService } from "./service";

const NOT_FOUND = () => new AppError("NOT_FOUND", "That group doesn't exist.");
/** One generic message for every reason someone can't be added: we never reveal who blocked whom. */
const CANT_ADD = () =>
  new AppError("FORBIDDEN", "One or more of those people can't be added to a group by you.");

export function createGroupService(ctx: AppContext, users: UserService, talk: TalkService) {
  const { db, hub, storage } = ctx;
  const notifier = notifierFor(ctx);

  async function candidate(inviter: string, username: string): Promise<string> {
    const row = await users.findByUsername(username);
    if (!row || row.p.userId === inviter || row.status !== "active" || !row.p.onboardingCompletedAt)
      throw CANT_ADD();
    const rel = await users.relation(inviter, row.p.userId);
    if (!contactAllowed(row.prefs.whoCanInvite as ContactPolicy, rel)) throw CANT_ADD();
    return row.p.userId;
  }

  const notify = (ids: Iterable<string>, conversationId: string) =>
    hub.sendMany(ids, { type: "conversation.updated", conversationId });

  async function create(me: string, title: string, usernames: string[]): Promise<string> {
    await assertAllowed(db, me, "messaging");
    const names = [...new Set(usernames.map((u) => u.toLowerCase()))];
    const ids: string[] = [];
    for (const n of names) ids.push(await candidate(me, n));
    const unique = [...new Set(ids)];
    if (unique.length === 0 || unique.length + 1 > MAX_GROUP_MEMBERS)
      throw new AppError("VALIDATION_ERROR", `Groups can have up to ${MAX_GROUP_MEMBERS} people.`);
    const id = await db.transaction(async (tx) => {
      const c = await tx.execute<{ id: string }>(sql`
        insert into conversations (kind, title, established, created_by)
        values ('group', ${title}, true, ${me}) returning id`);
      const cid = (c.rows[0] as { id: string }).id;
      await tx.execute(sql`
        insert into conversation_members (conversation_id, user_id, role, status)
        values (${cid}, ${me}, 'owner', 'active')`);
      for (const u of unique)
        await tx.execute(sql`
          insert into conversation_members (conversation_id, user_id, role, status, invited_by)
          values (${cid}, ${u}, 'member', 'invited', ${me})`);
      return cid;
    });
    notify(unique, id);
    for (const u of unique)
      await notifier.notify({
        userId: u,
        kind: "group_invite",
        actorId: me,
        conversationId: id,
        dedupeKey: `ginv:${id}`,
        data: { title },
      });
    return id;
  }

  /** Locks the group and returns my role, or NOT_FOUND. Membership changes serialise on this lock. */
  async function lockedRole(
    tx: Pick<typeof db, "execute">,
    me: string,
    id: string,
    statuses = ["active"],
  ) {
    if (!/^[0-9a-f-]{36}$/.test(id)) throw NOT_FOUND();
    const r = await tx.execute<{ role: string; status: string }>(sql`
      select m.role, m.status from conversations c
      join conversation_members m on m.conversation_id = c.id and m.user_id = ${me}
      where c.id = ${id} and c.kind = 'group' for update of c`);
    const row = r.rows[0];
    if (!row || !statuses.includes(row.status)) throw NOT_FOUND();
    return row.role as "owner" | "admin" | "member";
  }

  async function invite(me: string, id: string, username: string): Promise<void> {
    await assertAllowed(db, me, "invitations");
    const target = await candidate(me, username);
    await db.transaction(async (tx) => {
      const role = await lockedRole(tx, me, id);
      if (role === "member") throw new AppError("FORBIDDEN", "Only admins can add people.");
      const n = await tx.execute<{ n: number }>(sql`
        select count(*)::int as n from conversation_members
        where conversation_id = ${id} and status in ('active', 'invited')`);
      const existing = await tx.execute<{ status: string }>(
        sql`select status from conversation_members where conversation_id = ${id} and user_id = ${target}`,
      );
      const st = existing.rows[0]?.status;
      if (st === "active" || st === "invited")
        throw new AppError("CONFLICT", "They're already in this group or have been invited.");
      if ((n.rows[0]?.n ?? 0) >= MAX_GROUP_MEMBERS)
        throw new AppError("CONFLICT", `Groups can have up to ${MAX_GROUP_MEMBERS} people.`);
      if (st)
        await tx.execute(sql`
          update conversation_members set status = 'invited', role = 'member', invited_by = ${me}, updated_at = now()
          where conversation_id = ${id} and user_id = ${target}`);
      else
        await tx.execute(sql`
          insert into conversation_members (conversation_id, user_id, role, status, invited_by)
          values (${id}, ${target}, 'member', 'invited', ${me})`);
    });
    notify([...(await talk.activeMemberIds(id)), target], id);
    await notifier.notify({
      userId: target,
      kind: "group_invite",
      actorId: me,
      conversationId: id,
      dedupeKey: `ginv:${id}`,
    });
  }

  async function respond(me: string, id: string, accept: boolean): Promise<void> {
    await db.transaction(async (tx) => {
      await lockedRole(tx, me, id, ["invited"]);
      if (accept)
        await tx.execute(sql`
          update conversation_members set status = 'active', updated_at = now(),
            joined_seq = (select coalesce(max(seq), 0) from messages),
            last_read_seq = (select coalesce(max(seq), 0) from messages)
          where conversation_id = ${id} and user_id = ${me}`);
      else
        await tx.execute(sql`
          update conversation_members set status = 'left', updated_at = now()
          where conversation_id = ${id} and user_id = ${me}`);
    });
    notify([...(await talk.activeMemberIds(id)), me], id);
  }

  async function rename(me: string, id: string, title: string): Promise<void> {
    await db.transaction(async (tx) => {
      const role = await lockedRole(tx, me, id);
      if (role === "member") throw new AppError("FORBIDDEN", "Only admins can rename the group.");
      await tx.execute(
        sql`update conversations set title = ${title}, updated_at = now() where id = ${id}`,
      );
    });
    notify(await talk.activeMemberIds(id), id);
  }

  async function remove(me: string, id: string, username: string): Promise<void> {
    const row = await users.findByUsername(username);
    if (!row) throw new AppError("NOT_FOUND", "That person isn't in this group.");
    const target = row.p.userId;
    if (target === me) throw new AppError("VALIDATION_ERROR", "Use “Leave group” to leave.");
    await db.transaction(async (tx) => {
      const role = await lockedRole(tx, me, id);
      if (role === "member") throw new AppError("FORBIDDEN", "Only admins can remove people.");
      const t = await tx.execute<{ role: string; status: string }>(
        sql`select role, status from conversation_members where conversation_id = ${id} and user_id = ${target}`,
      );
      const tr = t.rows[0];
      if (!tr || !["active", "invited"].includes(tr.status))
        throw new AppError("NOT_FOUND", "That person isn't in this group.");
      if (role === "admin" && tr.role !== "member")
        throw new AppError("FORBIDDEN", "Admins can't remove other admins or the owner.");
      await tx.execute(sql`
        update conversation_members set status = 'removed', updated_at = now()
        where conversation_id = ${id} and user_id = ${target}`);
    });
    notify([...(await talk.activeMemberIds(id)), target], id);
  }

  async function setRole(me: string, id: string, username: string, next: "admin" | "member") {
    const row = await users.findByUsername(username);
    if (!row) throw new AppError("NOT_FOUND", "That person isn't in this group.");
    await db.transaction(async (tx) => {
      const role = await lockedRole(tx, me, id);
      if (role !== "owner") throw new AppError("FORBIDDEN", "Only the owner can change roles.");
      if (row.p.userId === me) throw new AppError("VALIDATION_ERROR", "You are the owner.");
      const u = await tx.execute(sql`
        update conversation_members set role = ${next}, updated_at = now()
        where conversation_id = ${id} and user_id = ${row.p.userId} and status = 'active'`);
      if ((u.rowCount ?? 0) === 0)
        throw new AppError("NOT_FOUND", "That person isn't in this group.");
    });
    notify(await talk.activeMemberIds(id), id);
  }

  /** Removes a conversation and every stored voice file in it. */
  async function purgeConversation(id: string): Promise<void> {
    const keys = await db.execute<{ voice_key: string }>(
      sql`select voice_key from messages where conversation_id = ${id} and voice_key is not null`,
    );
    for (const k of keys.rows) await storage.delete(k.voice_key);
    await db.execute(sql`delete from conversations where id = ${id}`);
  }

  async function leave(me: string, id: string): Promise<void> {
    let empty = false;
    let others: string[] = [];
    await db.transaction(async (tx) => {
      const role = await lockedRole(tx, me, id, ["active", "invited"]);
      await tx.execute(sql`
        update conversation_members set status = 'left', updated_at = now()
        where conversation_id = ${id} and user_id = ${me}`);
      const rest = await tx.execute<{ user_id: string }>(sql`
        select user_id from conversation_members where conversation_id = ${id} and status = 'active'
        order by case role when 'owner' then 0 when 'admin' then 1 else 2 end, created_at`);
      others = rest.rows.map((r) => r.user_id);
      if (others.length === 0) {
        empty = true;
        return;
      }
      if (role === "owner")
        await tx.execute(sql`
          update conversation_members set role = 'owner', updated_at = now()
          where conversation_id = ${id} and user_id = ${others[0]}`);
    });
    if (empty) await purgeConversation(id);
    else notify(others, id);
    notify([me], id);
  }

  return { create, invite, respond, rename, remove, setRole, leave, purgeConversation };
}
export type GroupService = ReturnType<typeof createGroupService>;
