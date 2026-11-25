import { randomUUID } from "node:crypto";
import {
  type CommunitiesPage,
  type CommunityAccess,
  type CommunityCard,
  type CommunityDto,
  type CommunityKind,
  type CommunityMemberDto,
  type CommunityMemberStatus,
  type CommunityMembersPage,
  type CommunityRole,
  type CommunityRule,
  MAX_COMMUNITIES_PER_DAY,
  MAX_MEMBERS,
  MAX_OWNED_COMMUNITIES,
  type ModAction,
  type ModLogPage,
  type MyMembership,
} from "@veya/shared";
import { sql } from "drizzle-orm";
import type { Database } from "../../db/client";
import type { AppContext } from "../../lib/context";
import { AppError } from "../../lib/errors";
import { expressFor } from "../express/service";
import { notifierFor } from "../notifications/notifier";
import { cardsFor } from "../talk/core";
import { createUserService } from "../users/service";
import { type ContactPolicy, contactAllowed } from "../users/visibility";

const RESERVED = new Set([
  "new",
  "admin",
  "administrator",
  "moderator",
  "mods",
  "veya",
  "support",
  "help",
  "official",
  "staff",
  "system",
  "explore",
  "settings",
  "api",
  "about",
]);
const NOT_FOUND = () => new AppError("NOT_FOUND", "That community doesn't exist.");
const CANT_JOIN = () => new AppError("FORBIDDEN", "You can't join this community.");
const clean = (v: string) =>
  v
    .normalize("NFC")
    // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping control characters is the point
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
    .trim();

type CRow = {
  id: string;
  slug: string;
  name: string;
  description: string;
  kind: CommunityKind;
  access: CommunityAccess;
  max_members: number;
  rules: CommunityRule[];
  created_at: string;
  member_count: number;
  topics: string[] | null;
  my_role: CommunityRole | null;
  my_status: CommunityMemberStatus | null;
  my_notify: boolean | null;
};
type Tx = Pick<Database, "execute">;

const isMod = (r: CommunityRole | null | undefined) => r === "owner" || r === "moderator";

export function createCommunityService(ctx: AppContext) {
  const { db } = ctx;
  const notifier = notifierFor(ctx);
  const users = createUserService(ctx);
  const posts = expressFor(ctx);

  const SELECT = (viewer: string | null) => sql`
    select c.id, c.slug, c.name, c.description, c.kind, c.access, c.max_members, c.rules, c.created_at::text,
      (select count(*)::int from community_members m where m.community_id = c.id and m.status = 'active') as member_count,
      (select array_agg(t.tag order by t.tag) from community_topics t where t.community_id = c.id) as topics,
      mm.role as my_role,
      mm.status as my_status,
      mm.notify_discussions as my_notify
    from communities c
    left join community_members mm on mm.community_id = c.id and ${viewer ? sql`mm.user_id = ${viewer}` : sql`false`}`;

  const me_ = (r: CRow): MyMembership => ({
    role: r.my_status === "active" ? r.my_role : null,
    status: r.my_status,
    notifyDiscussions: r.my_notify ?? false,
  });
  const card = (r: CRow): CommunityCard => ({
    slug: r.slug,
    name: r.name,
    description: r.description,
    kind: r.kind,
    access: r.access,
    topics: r.topics ?? [],
    memberCount: r.member_count,
    me: me_(r),
  });

  async function row(viewer: string | null, slug: string): Promise<CRow> {
    const r = (await db.execute<CRow>(sql`${SELECT(viewer)} where c.slug = ${slug.toLowerCase()}`))
      .rows[0];
    if (!r) throw NOT_FOUND();
    return r;
  }
  function dto(r: CRow): CommunityDto {
    const active = r.my_status === "active";
    const canView = r.access === "public" || active;
    return {
      ...card(r),
      maxMembers: r.max_members,
      rules: canView ? r.rules : null,
      createdAt: new Date(r.created_at).toISOString(),
      canView,
      canPost: active,
      canModerate: active && isMod(r.my_role),
    };
  }

  /** Locks the community row: membership changes (and the size limit) serialise on it. */
  async function lock(
    tx: Tx,
    slug: string,
  ): Promise<{ id: string; name: string; max: number; access: CommunityAccess }> {
    const r = await tx.execute<{
      id: string;
      name: string;
      max_members: number;
      access: CommunityAccess;
    }>(
      sql`select id, name, max_members, access from communities where slug = ${slug.toLowerCase()} for update`,
    );
    const c = r.rows[0];
    if (!c) throw NOT_FOUND();
    return { id: c.id, name: c.name, max: c.max_members, access: c.access };
  }
  async function membership(tx: Tx, cid: string, uid: string) {
    const r = await tx.execute<{ role: CommunityRole; status: CommunityMemberStatus }>(
      sql`select role, status from community_members where community_id = ${cid} and user_id = ${uid}`,
    );
    return r.rows[0] ?? null;
  }
  async function activeCount(tx: Tx, cid: string): Promise<number> {
    const r = await tx.execute<{ n: number }>(
      sql`select count(*)::int as n from community_members where community_id = ${cid} and status = 'active'`,
    );
    return r.rows[0]?.n ?? 0;
  }
  async function log(
    tx: Tx,
    cid: string,
    actor: string | null,
    action: ModAction,
    target: string | null,
    note = "",
  ) {
    await tx.execute(sql`
      insert into community_mod_log (community_id, actor_id, target_user_id, action, note)
      values (${cid}, ${actor}, ${target}, ${action}, ${note.slice(0, 200)})`);
  }
  /** The signed-in person's role here, or FORBIDDEN/NOT_FOUND. Moderator actions start here. */
  async function requireMod(tx: Tx, cid: string, me: string): Promise<CommunityRole> {
    const m = await membership(tx, cid, me);
    if (m?.status !== "active") throw NOT_FOUND();
    if (!isMod(m.role)) throw new AppError("FORBIDDEN", "Only moderators can do that.");
    return m.role;
  }
  async function target(username: string): Promise<{ id: string }> {
    const u = await users.findByUsername(username);
    if (u?.status !== "active") throw new AppError("NOT_FOUND", "That person doesn't exist.");
    return { id: u.p.userId };
  }
  const modsOf = async (cid: string): Promise<string[]> =>
    (
      await db.execute<{ user_id: string }>(
        sql`select user_id from community_members where community_id = ${cid} and status = 'active' and role in ('owner','moderator')`,
      )
    ).rows.map((r) => r.user_id);

  // ── Creating and reading ───────────────────────────────────────────────
  async function create(
    me: string,
    i: {
      slug: string;
      name: string;
      description: string;
      access: CommunityAccess;
      kind: CommunityKind;
      topics: string[];
      rules: CommunityRule[];
    },
  ): Promise<CommunityDto> {
    if (RESERVED.has(i.slug)) throw new AppError("CONFLICT", "That address isn't available.");
    const owned = await db.execute<{ owned: number; today: number }>(sql`
      select count(*) filter (where m.role = 'owner' and m.status = 'active')::int as owned,
             count(*) filter (where m.role = 'owner' and c.created_at > now() - interval '1 day')::int as today
      from community_members m join communities c on c.id = m.community_id where m.user_id = ${me}`);
    if ((owned.rows[0]?.owned ?? 0) >= MAX_OWNED_COMMUNITIES)
      throw new AppError("CONFLICT", `You can run up to ${MAX_OWNED_COMMUNITIES} communities.`);
    if ((owned.rows[0]?.today ?? 0) >= MAX_COMMUNITIES_PER_DAY)
      throw new AppError(
        "RATE_LIMITED",
        "You've created a few communities today. Try again tomorrow.",
      );
    const topics = [...new Set(i.topics)];
    const rules = i.rules.map((r) => ({ title: clean(r.title), body: clean(r.body) }));
    const id = randomUUID();
    try {
      await db.transaction(async (tx) => {
        await tx.execute(sql`
          insert into communities (id, slug, name, description, kind, access, max_members, rules, created_by)
          values (${id}, ${i.slug}, ${clean(i.name)}, ${clean(i.description)}, ${i.kind}, ${i.access},
                  ${MAX_MEMBERS[i.kind]}, ${JSON.stringify(rules)}::jsonb, ${me})`);
        for (const t of topics)
          await tx.execute(
            sql`insert into community_topics (community_id, tag) values (${id}, ${t})`,
          );
        await tx.execute(
          sql`insert into community_members (community_id, user_id, role, status) values (${id}, ${me}, 'owner', 'active')`,
        );
      });
    } catch (e) {
      const code =
        (e as { code?: string; cause?: { code?: string } }).code ??
        (e as { cause?: { code?: string } }).cause?.code;
      if (code === "23505" || /communities_slug_idx/.test(String(e)))
        throw new AppError("CONFLICT", "That address is already taken.");
      throw e;
    }
    return dto(await row(me, i.slug));
  }

  async function get(viewer: string | null, slug: string): Promise<CommunityDto> {
    return dto(await row(viewer, slug));
  }

  async function list(
    viewer: string | null,
    q: {
      scope: "mine" | "discover";
      q?: string | undefined;
      topic?: string | undefined;
      cursor?: string | undefined;
      limit: number;
    },
  ): Promise<CommunitiesPage> {
    if (q.scope === "mine" && !viewer) throw new AppError("UNAUTHENTICATED", "Please sign in.");
    let cur: { at: string; id: string } | null = null;
    if (q.cursor) {
      try {
        const v = JSON.parse(Buffer.from(q.cursor, "base64url").toString("utf8"));
        if (
          typeof v.at === "string" &&
          !Number.isNaN(Date.parse(v.at)) &&
          /^[0-9a-f-]{36}$/.test(v.id)
        )
          cur = v;
      } catch {
        /* below */
      }
      if (!cur) throw new AppError("VALIDATION_ERROR", "That page link is no longer valid.");
    }
    const like = q.q ? `%${q.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
    const where = [
      q.scope === "mine"
        ? sql`mm.status = 'active'`
        : // Discovery shows public communities only, and never ones I'm banned from.
          sql`c.access = 'public' and (mm.status is null or mm.status <> 'banned')`,
      like
        ? sql`(c.name ilike ${like} or c.slug ilike ${like} or exists(select 1 from community_topics t where t.community_id = c.id and t.tag = ${q.q?.toLowerCase()}))`
        : sql`true`,
      q.topic
        ? sql`exists(select 1 from community_topics t where t.community_id = c.id and t.tag = ${q.topic})`
        : sql`true`,
      cur ? sql`(c.created_at, c.id) < (${cur.at}::timestamptz, ${cur.id}::uuid)` : sql`true`,
    ].reduce((a, b) => sql`${a} and ${b}`);
    const res = await db.execute<CRow>(
      sql`${SELECT(viewer)} where ${where} order by c.created_at desc, c.id desc limit ${q.limit + 1}`,
    );
    const rows = res.rows;
    const page = rows.slice(0, q.limit);
    const last = rows.length > q.limit ? page[page.length - 1] : undefined;
    return {
      items: page.map(card),
      nextCursor: last
        ? Buffer.from(JSON.stringify({ at: last.created_at, id: last.id })).toString("base64url")
        : null,
    };
  }

  async function update(
    me: string,
    slug: string,
    patch: {
      name?: string;
      description?: string;
      access?: CommunityAccess;
      topics?: string[];
      rules?: CommunityRule[];
    },
  ): Promise<CommunityDto> {
    await db.transaction(async (tx) => {
      const c = await lock(tx, slug);
      const role = await requireMod(tx, c.id, me);
      if ((patch.name !== undefined || patch.access !== undefined) && role !== "owner")
        throw new AppError("FORBIDDEN", "Only the owner can change the name or who can join.");
      if (patch.name !== undefined)
        await tx.execute(
          sql`update communities set name = ${clean(patch.name)}, updated_at = now() where id = ${c.id}`,
        );
      if (patch.description !== undefined)
        await tx.execute(
          sql`update communities set description = ${clean(patch.description)}, updated_at = now() where id = ${c.id}`,
        );
      if (patch.access !== undefined)
        await tx.execute(
          sql`update communities set access = ${patch.access}, updated_at = now() where id = ${c.id}`,
        );
      if (patch.rules !== undefined)
        await tx.execute(
          sql`update communities set rules = ${JSON.stringify(patch.rules.map((r) => ({ title: clean(r.title), body: clean(r.body) })))}::jsonb, updated_at = now() where id = ${c.id}`,
        );
      if (patch.topics !== undefined) {
        await tx.execute(sql`delete from community_topics where community_id = ${c.id}`);
        for (const t of new Set(patch.topics))
          await tx.execute(
            sql`insert into community_topics (community_id, tag) values (${c.id}, ${t})`,
          );
      }
      await log(tx, c.id, me, "edit", null, Object.keys(patch).join(", "));
    });
    return get(me, slug);
  }

  // ── Joining and leaving ────────────────────────────────────────────────
  async function join(me: string, slug: string): Promise<CommunityDto> {
    let askedMods: { id: string; mods: string[] } | null = null;
    await db.transaction(async (tx) => {
      const c = await lock(tx, slug);
      const m = await membership(tx, c.id, me);
      if (m?.status === "banned") throw CANT_JOIN();
      if (m?.status === "active" || m?.status === "pending") return;
      const accepting = m?.status === "invited" || c.access === "public";
      if (accepting) {
        if ((await activeCount(tx, c.id)) >= c.max)
          throw new AppError("CONFLICT", "This community is full.");
        if (m)
          await tx.execute(
            sql`update community_members set status = 'active', role = 'member', updated_at = now() where community_id = ${c.id} and user_id = ${me}`,
          );
        else
          await tx.execute(
            sql`insert into community_members (community_id, user_id, role, status) values (${c.id}, ${me}, 'member', 'active')`,
          );
        return;
      }
      if (m)
        await tx.execute(
          sql`update community_members set status = 'pending', role = 'member', updated_at = now() where community_id = ${c.id} and user_id = ${me}`,
        );
      else
        await tx.execute(
          sql`insert into community_members (community_id, user_id, role, status) values (${c.id}, ${me}, 'member', 'pending')`,
        );
      askedMods = { id: c.id, mods: await modsOf(c.id) };
    });
    if (askedMods) {
      const a = askedMods as { id: string; mods: string[] };
      for (const mod of a.mods)
        await notifier.notify({
          userId: mod,
          kind: "community_request",
          actorId: me,
          communityId: a.id,
          dedupeKey: `req:${a.id}`,
        });
    }
    return get(me, slug);
  }

  async function leave(me: string, slug: string): Promise<void> {
    let emptied: string | null = null;
    await db.transaction(async (tx) => {
      const c = await lock(tx, slug);
      const m = await membership(tx, c.id, me);
      if (!m || m.status === "left" || m.status === "banned") return;
      await tx.execute(
        sql`update community_members set status = 'left', role = 'member', updated_at = now() where community_id = ${c.id} and user_id = ${me}`,
      );
      if (m.role === "owner" && m.status === "active") {
        const heir = await tx.execute<{ user_id: string }>(sql`
          select user_id from community_members where community_id = ${c.id} and status = 'active'
          order by case role when 'moderator' then 0 else 1 end, created_at limit 1`);
        const h = heir.rows[0]?.user_id;
        if (h) {
          await tx.execute(
            sql`update community_members set role = 'owner', updated_at = now() where community_id = ${c.id} and user_id = ${h}`,
          );
          await log(tx, c.id, me, "transfer", h, "owner left");
        } else emptied = c.id;
      }
    });
    if (emptied) await purge(emptied);
  }

  /** Deletes a community nobody is left in, with its discussions and their media. */
  async function purge(id: string): Promise<void> {
    const roots = await db.execute<{ id: string }>(
      sql`select id from posts where community_id = ${id}`,
    );
    for (const r of roots.rows) await posts.adminRemove(r.id);
    await db.execute(sql`delete from communities where id = ${id}`);
  }

  // ── Invitations, requests, members ─────────────────────────────────────
  async function invite(me: string, slug: string, username: string): Promise<void> {
    const t = await users.findByUsername(username);
    // One generic message: we never reveal who has blocked whom or who is banned.
    const cant = () => new AppError("FORBIDDEN", "That person can't be invited by you.");
    if (t?.status !== "active" || !t.p.onboardingCompletedAt || t.p.userId === me) throw cant();
    const rel = await users.relation(me, t.p.userId);
    if (!contactAllowed(t.prefs.whoCanInvite as ContactPolicy, rel)) throw cant();
    let notified: { id: string } | null = null;
    await db.transaction(async (tx) => {
      const c = await lock(tx, slug);
      await requireMod(tx, c.id, me);
      const m = await membership(tx, c.id, t.p.userId);
      if (m?.status === "banned") throw cant();
      if (m?.status === "active" || m?.status === "invited")
        throw new AppError("CONFLICT", "They're already in this community or have been invited.");
      if (m?.status === "pending") {
        if ((await activeCount(tx, c.id)) >= c.max)
          throw new AppError("CONFLICT", "This community is full.");
        await tx.execute(
          sql`update community_members set status = 'active', updated_at = now() where community_id = ${c.id} and user_id = ${t.p.userId}`,
        );
        await log(tx, c.id, me, "approve", t.p.userId);
        notified = { id: c.id };
        return;
      }
      if ((await activeCount(tx, c.id)) >= c.max)
        throw new AppError("CONFLICT", "This community is full.");
      if (m)
        await tx.execute(
          sql`update community_members set status = 'invited', role = 'member', invited_by = ${me}, updated_at = now() where community_id = ${c.id} and user_id = ${t.p.userId}`,
        );
      else
        await tx.execute(
          sql`insert into community_members (community_id, user_id, role, status, invited_by) values (${c.id}, ${t.p.userId}, 'member', 'invited', ${me})`,
        );
      notified = { id: c.id };
    });
    if (notified)
      await notifier.notify({
        userId: t.p.userId,
        kind: "community_invite",
        actorId: me,
        communityId: (notified as { id: string }).id,
        dedupeKey: `inv:${(notified as { id: string }).id}`,
      });
  }

  async function decide(
    me: string,
    slug: string,
    username: string,
    approve: boolean,
  ): Promise<void> {
    const t = await target(username);
    let cid = "";
    await db.transaction(async (tx) => {
      const c = await lock(tx, slug);
      cid = c.id;
      await requireMod(tx, c.id, me);
      const m = await membership(tx, c.id, t.id);
      if (m?.status !== "pending")
        throw new AppError("NOT_FOUND", "There's no request from that person.");
      if (approve && (await activeCount(tx, c.id)) >= c.max)
        throw new AppError("CONFLICT", "This community is full.");
      await tx.execute(
        sql`update community_members set status = ${approve ? "active" : "left"}, updated_at = now() where community_id = ${c.id} and user_id = ${t.id}`,
      );
      await log(tx, c.id, me, approve ? "approve" : "deny", t.id);
    });
    if (approve)
      await notifier.notify({
        userId: t.id,
        kind: "community_approved",
        actorId: me,
        communityId: cid,
      });
  }

  async function members(
    me: string,
    slug: string,
    q: {
      view: "members" | "requests" | "invited" | "banned";
      cursor?: string | undefined;
      limit: number;
    },
  ): Promise<CommunityMembersPage> {
    const c = await row(me, slug);
    const active = c.my_status === "active";
    if (!active) throw new AppError("FORBIDDEN", "Join this community to see who's in it.");
    if (q.view !== "members" && !isMod(c.my_role))
      throw new AppError("FORBIDDEN", "Only moderators can see that.");
    const status = { members: "active", requests: "pending", invited: "invited", banned: "banned" }[
      q.view
    ];
    let cur: { at: string; id: string } | null = null;
    if (q.cursor) {
      try {
        const v = JSON.parse(Buffer.from(q.cursor, "base64url").toString("utf8"));
        if (
          typeof v.at === "string" &&
          !Number.isNaN(Date.parse(v.at)) &&
          /^[0-9a-f-]{36}$/.test(v.id)
        )
          cur = v;
      } catch {
        /* below */
      }
      if (!cur) throw new AppError("VALIDATION_ERROR", "That page link is no longer valid.");
    }
    const res = await db.execute<{
      user_id: string;
      role: CommunityRole;
      status: CommunityMemberStatus;
      at: string;
    }>(sql`
      select m.user_id, m.role, m.status, m.created_at::text as at
      from community_members m join users u on u.id = m.user_id
      where m.community_id = ${c.id} and m.status = ${status} and u.status = 'active'
        and not exists(select 1 from blocks b where (b.blocker_id = ${me} and b.blocked_id = m.user_id)
                         or (b.blocker_id = m.user_id and b.blocked_id = ${me}))
        ${cur ? sql`and (m.created_at, m.user_id) > (${cur.at}::timestamptz, ${cur.id}::uuid)` : sql``}
      order by m.created_at, m.user_id limit ${q.limit + 1}`);
    const page = res.rows.slice(0, q.limit);
    const cards = await cardsFor(
      db,
      page.map((r) => r.user_id),
    );
    const items: CommunityMemberDto[] = page.flatMap((r) => {
      const p = cards.get(r.user_id);
      return p
        ? [
            {
              username: p.username,
              displayName: p.displayName,
              avatarUrl: p.avatarUrl,
              role: r.role,
              status: r.status,
              since: new Date(r.at).toISOString(),
            },
          ]
        : [];
    });
    const last = res.rows.length > q.limit ? page[page.length - 1] : undefined;
    return {
      items,
      nextCursor: last
        ? Buffer.from(JSON.stringify({ at: last.at, id: last.user_id })).toString("base64url")
        : null,
    };
  }

  async function setRole(
    me: string,
    slug: string,
    username: string,
    role: "moderator" | "member",
  ): Promise<void> {
    const t = await target(username);
    let cid = "";
    await db.transaction(async (tx) => {
      const c = await lock(tx, slug);
      cid = c.id;
      const mine = await requireMod(tx, c.id, me);
      if (mine !== "owner") throw new AppError("FORBIDDEN", "Only the owner can change roles.");
      if (t.id === me) throw new AppError("VALIDATION_ERROR", "You are the owner.");
      const m = await membership(tx, c.id, t.id);
      if (m?.status !== "active") throw new AppError("NOT_FOUND", "That person isn't a member.");
      await tx.execute(
        sql`update community_members set role = ${role}, updated_at = now() where community_id = ${c.id} and user_id = ${t.id}`,
      );
      await log(tx, c.id, me, role === "moderator" ? "promote" : "demote", t.id);
    });
    if (role === "moderator")
      await notifier.notify({
        userId: t.id,
        kind: "community_role",
        actorId: me,
        communityId: cid,
      });
  }

  async function transfer(me: string, slug: string, username: string): Promise<void> {
    const t = await target(username);
    await db.transaction(async (tx) => {
      const c = await lock(tx, slug);
      const mine = await requireMod(tx, c.id, me);
      if (mine !== "owner")
        throw new AppError("FORBIDDEN", "Only the owner can hand over the community.");
      if (t.id === me) throw new AppError("VALIDATION_ERROR", "You are already the owner.");
      const m = await membership(tx, c.id, t.id);
      if (m?.status !== "active") throw new AppError("NOT_FOUND", "That person isn't a member.");
      await tx.execute(
        sql`update community_members set role = 'moderator', updated_at = now() where community_id = ${c.id} and user_id = ${me}`,
      );
      await tx.execute(
        sql`update community_members set role = 'owner', updated_at = now() where community_id = ${c.id} and user_id = ${t.id}`,
      );
      await log(tx, c.id, me, "transfer", t.id);
    });
  }

  /** Removing and banning share one rule: moderators act on members, only the owner acts on moderators. */
  async function sanction(
    me: string,
    slug: string,
    username: string,
    kind: "remove" | "ban" | "unban",
    reason: string,
  ): Promise<void> {
    const t = await target(username);
    if (t.id === me)
      throw new AppError("VALIDATION_ERROR", "You can't do that to yourself. Use Leave.");
    let cid = "";
    await db.transaction(async (tx) => {
      const c = await lock(tx, slug);
      cid = c.id;
      const mine = await requireMod(tx, c.id, me);
      const m = await membership(tx, c.id, t.id);
      if (!m) throw new AppError("NOT_FOUND", "That person isn't in this community.");
      if (kind === "unban") {
        if (m.status !== "banned") throw new AppError("NOT_FOUND", "That person isn't banned.");
        await tx.execute(
          sql`update community_members set status = 'left', updated_at = now() where community_id = ${c.id} and user_id = ${t.id}`,
        );
        await log(tx, c.id, me, "unban", t.id);
        return;
      }
      if (m.status === "banned") return;
      if (m.status === "active" && m.role === "owner")
        throw new AppError(
          "FORBIDDEN",
          "The owner can't be removed. Hand the community over first.",
        );
      if (m.status === "active" && m.role === "moderator" && mine !== "owner")
        throw new AppError("FORBIDDEN", "Only the owner can act on a moderator.");
      await tx.execute(
        sql`update community_members set status = ${kind === "ban" ? "banned" : "left"}, role = 'member', updated_at = now() where community_id = ${c.id} and user_id = ${t.id}`,
      );
      await log(tx, c.id, me, kind === "ban" ? "ban" : "remove_member", t.id, reason);
    });
    if (kind !== "unban")
      await notifier.notify({
        userId: t.id,
        kind: "community_removed",
        actorId: me,
        communityId: cid,
        data: { action: kind === "ban" ? "banned" : "removed", reason: reason.slice(0, 200) },
      });
  }

  async function removePost(
    me: string,
    slug: string,
    postId: string,
    reason: string,
  ): Promise<void> {
    if (!/^[0-9a-f-]{36}$/.test(postId))
      throw new AppError("NOT_FOUND", "That post doesn't exist.");
    let author: string | null = null;
    let cid = "";
    await db.transaction(async (tx) => {
      const c = await lock(tx, slug);
      cid = c.id;
      await requireMod(tx, c.id, me);
      const p = await tx.execute<{ id: string; author_id: string }>(sql`
        select x.id, x.author_id from posts x join posts r on r.id = coalesce(x.parent_id, x.id)
        where x.id = ${postId} and r.community_id = ${c.id}`);
      const row = p.rows[0];
      if (!row) throw new AppError("NOT_FOUND", "That post isn't in this community.");
      author = row.author_id;
      await log(tx, c.id, me, "remove_post", row.author_id, reason);
    });
    await posts.adminRemove(postId);
    if (author && author !== me)
      await notifier.notify({
        userId: author,
        kind: "community_removed",
        actorId: me,
        communityId: cid,
        data: { action: "post", reason: reason.slice(0, 200) },
      });
  }

  async function modLog(
    me: string,
    slug: string,
    q: { cursor?: string | undefined; limit: number },
  ): Promise<ModLogPage> {
    const c = await row(me, slug);
    if (c.my_status !== "active" || !isMod(c.my_role))
      throw new AppError("FORBIDDEN", "Only moderators can see the moderation log.");
    let cur: { at: string; id: string } | null = null;
    if (q.cursor) {
      try {
        const v = JSON.parse(Buffer.from(q.cursor, "base64url").toString("utf8"));
        if (
          typeof v.at === "string" &&
          !Number.isNaN(Date.parse(v.at)) &&
          /^[0-9a-f-]{36}$/.test(v.id)
        )
          cur = v;
      } catch {
        /* below */
      }
      if (!cur) throw new AppError("VALIDATION_ERROR", "That page link is no longer valid.");
    }
    const res = await db.execute<{
      id: string;
      action: ModAction;
      actor_id: string | null;
      target_user_id: string | null;
      note: string;
      at: string;
    }>(sql`
      select id, action, actor_id, target_user_id, note, created_at::text as at from community_mod_log
      where community_id = ${c.id} ${cur ? sql`and (created_at, id) < (${cur.at}::timestamptz, ${cur.id}::uuid)` : sql``}
      order by created_at desc, id desc limit ${q.limit + 1}`);
    const page = res.rows.slice(0, q.limit);
    const cards = await cardsFor(
      db,
      page.flatMap((r) => [r.actor_id, r.target_user_id].filter((x): x is string => !!x)),
    );
    const who = (id: string | null) => {
      const p = id ? cards.get(id) : undefined;
      return p ? { username: p.username, displayName: p.displayName } : null;
    };
    const last = res.rows.length > q.limit ? page[page.length - 1] : undefined;
    return {
      items: page.map((r) => ({
        id: r.id,
        action: r.action,
        actor: who(r.actor_id),
        target: who(r.target_user_id),
        note: r.note,
        at: new Date(r.at).toISOString(),
      })),
      nextCursor: last
        ? Buffer.from(JSON.stringify({ at: last.at, id: last.id })).toString("base64url")
        : null,
    };
  }

  async function setMemberSettings(
    me: string,
    slug: string,
    patch: { notifyDiscussions?: boolean | undefined },
  ): Promise<CommunityDto> {
    const c = await row(me, slug);
    if (c.my_status !== "active") throw new AppError("FORBIDDEN", "Join this community first.");
    if (patch.notifyDiscussions !== undefined)
      await db.execute(
        sql`update community_members set notify_discussions = ${patch.notifyDiscussions}, updated_at = now() where community_id = ${c.id} and user_id = ${me}`,
      );
    return get(me, slug);
  }

  return {
    create,
    get,
    list,
    update,
    join,
    leave,
    invite,
    decide,
    members,
    setRole,
    transfer,
    sanction,
    removePost,
    modLog,
    setMemberSettings,
  };
}
export type CommunityService = ReturnType<typeof createCommunityService>;
