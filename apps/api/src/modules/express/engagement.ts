import type { ContinueResult, PostDto, ReactionKind, ReactorsPage, VoiceStyle } from "@veya/shared";
import { sql } from "drizzle-orm";
import type { AppContext } from "../../lib/context";
import { AppError } from "../../lib/errors";
import type { createInvitationService } from "../meet/invitations";
import { notifierFor } from "../notifications/notifier";
import { cardsFor, directKey } from "../talk/core";
import type { ExpressService } from "./service";

type Invites = ReturnType<typeof createInvitationService>;
const NOT_FOUND = () => new AppError("NOT_FOUND", "That post doesn't exist.");
const UUID_RE = /^[0-9a-f-]{36}$/;

/**
 * Reactions, reposts, "continue privately" and shared styles. Every operation starts from the single
 * visibility rule (ExpressService.visibleRow): if you can't see a post you can't react to it, share it, ask
 * its author about it or read its style, and the answer is indistinguishable from "no such post".
 */
export function createEngagementService(ctx: AppContext, posts: ExpressService, invites: Invites) {
  const { db } = ctx;

  async function target(me: string, id: string) {
    const r = await posts.visibleRow(me, id);
    if (r.status !== "published") throw NOT_FOUND();
    return r;
  }

  // ── Reactions ────────────────────────────────────────────────────────────
  async function react(me: string, id: string, kind: ReactionKind): Promise<PostDto> {
    const r = await target(me, id);
    if (r.author_id === me)
      throw new AppError("VALIDATION_ERROR", "You can't react to your own post.");
    // One reaction per person per post: choosing another kind replaces the first, never adds a second.
    const up = await db.execute<{ fresh: boolean }>(sql`
      insert into post_reactions (post_id, user_id, kind) values (${r.id}, ${me}, ${kind})
      on conflict (post_id, user_id) do update set kind = excluded.kind, created_at = now()
      returning (xmax = 0) as fresh`);
    // Tell the author once per new reaction (changing your mind doesn't notify again).
    if (up.rows[0]?.fresh)
      await notifierFor(ctx).notify({
        userId: r.author_id,
        kind: "reaction",
        actorId: me,
        postId: r.parent_id ?? r.id,
        dedupeKey: `reaction:${r.id}`,
        data: { reaction: kind },
      });
    return posts.get(me, r.id);
  }
  async function unreact(me: string, id: string): Promise<void> {
    if (!UUID_RE.test(id)) throw NOT_FOUND();
    await db.execute(sql`delete from post_reactions where post_id = ${id} and user_id = ${me}`);
  }
  /** Who reacted: only the author sees this, so reactions cannot be used to single people out. */
  async function reactors(
    me: string,
    id: string,
    cursor: string | undefined,
    limit: number,
  ): Promise<ReactorsPage> {
    const r = await posts.visibleRow(me, id);
    if (r.author_id !== me) throw NOT_FOUND();
    let cur: { at: string; id: string } | null = null;
    if (cursor) {
      try {
        const v = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
        if (typeof v.at === "string" && UUID_RE.test(v.id)) cur = v;
      } catch {
        /* handled below */
      }
      if (!cur) throw new AppError("VALIDATION_ERROR", "That page link is no longer valid.");
    }
    const res = await db.execute<{ user_id: string; kind: ReactionKind; at: string }>(sql`
      select pr.user_id, pr.kind, pr.created_at::text as at
      from post_reactions pr join users u on u.id = pr.user_id and u.status = 'active'
      where pr.post_id = ${r.id}
        and not exists(select 1 from blocks b where (b.blocker_id = ${me} and b.blocked_id = pr.user_id)
                        or (b.blocker_id = pr.user_id and b.blocked_id = ${me}))
        ${cur ? sql`and (pr.created_at, pr.user_id) < (${cur.at}::timestamptz, ${cur.id}::uuid)` : sql``}
      order by pr.created_at desc, pr.user_id desc limit ${limit + 1}`);
    const rows = res.rows.slice(0, limit);
    const cards = await cardsFor(
      db,
      rows.map((x) => x.user_id),
    );
    const last = rows[rows.length - 1];
    return {
      people: rows.flatMap((x) => {
        const c = cards.get(x.user_id);
        return c
          ? [
              {
                username: c.username,
                displayName: c.displayName,
                avatarUrl: c.avatarUrl,
                kind: x.kind,
              },
            ]
          : [];
      }),
      nextCursor:
        res.rows.length > limit && last
          ? Buffer.from(JSON.stringify({ at: last.at, id: last.user_id })).toString("base64url")
          : null,
    };
  }

  // ── Reposts ──────────────────────────────────────────────────────────────
  /**
   * Sharing a post with your own audience. Only top-level, published, PUBLIC posts of PUBLIC profiles can be
   * shared, so a repost can never widen who could already see something. Whoever sees a repost still passes
   * the original's visibility check at read time, so deleting or restricting the original removes it everywhere.
   */
  async function repost(me: string, id: string): Promise<PostDto> {
    const r = await target(me, id);
    if (r.parent_id)
      throw new AppError("VALIDATION_ERROR", "Replies can't be shared. Share the post instead.");
    if (r.author_id === me)
      throw new AppError("VALIDATION_ERROR", "You can't share your own post.");
    const pv = await db.execute<{ v: string }>(
      sql`select profile_visibility as v from user_preferences where user_id = ${r.author_id}`,
    );
    if (r.audience !== "public" || pv.rows[0]?.v !== "public")
      throw new AppError("FORBIDDEN", "This post can't be shared.");
    await db.execute(
      sql`insert into reposts (post_id, user_id) values (${r.id}, ${me}) on conflict (post_id, user_id) do nothing`,
    );
    return posts.get(me, r.id);
  }
  async function unrepost(me: string, id: string): Promise<void> {
    if (!UUID_RE.test(id)) throw NOT_FOUND();
    await db.execute(sql`delete from reposts where post_id = ${id} and user_id = ${me}`);
  }

  // ── Musical style reuse ─────────────────────────────────────────────────
  async function style(viewer: string | null, id: string): Promise<VoiceStyle> {
    const r = await posts.visibleRow(viewer, id);
    if (!r.voice_style) throw new AppError("NOT_FOUND", "The author hasn't shared this style.");
    return r.voice_style;
  }

  // ── Public → private ────────────────────────────────────────────────────
  /**
   * "Continue this privately" with the author of a post or reply. If the two already have a conversation,
   * it opens that (messaging rules still apply there). Otherwise it sends an ordinary invitation that
   * records which discussion it came from: the recipient's invitation preference, blocks, daily caps,
   * cooldowns and the right to decline all apply unchanged.
   */
  async function continuePrivately(
    me: string,
    id: string,
    note: string | undefined,
  ): Promise<ContinueResult> {
    const r = await target(me, id);
    if (r.author_id === me) throw new AppError("VALIDATION_ERROR", "That's your own post.");
    const key = directKey(me, r.author_id);
    const conv = await db.execute<{ id: string }>(sql`
      select c.id from conversations c
      join conversation_members m on m.conversation_id = c.id and m.user_id = ${me} and m.status = 'active'
      where c.direct_key = ${key}`);
    if (conv.rows[0]) return { kind: "conversation", conversationId: conv.rows[0].id };
    const card = (await cardsFor(db, [r.author_id])).get(r.author_id);
    if (!card) throw NOT_FOUND();
    const inv = await invites.send(me, {
      username: card.username,
      note,
      contextPostId: r.parent_id ?? r.id,
    });
    return { kind: "invitation", invitationId: inv.id, status: inv.status };
  }

  return { react, unreact, reactors, repost, unrepost, style, continuePrivately };
}
export type EngagementService = ReturnType<typeof createEngagementService>;
