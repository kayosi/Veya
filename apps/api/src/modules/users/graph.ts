import type { ConnectionCard, ConnectionsPage } from "@veya/shared";
import { sql } from "drizzle-orm";
import type { Database } from "../../db/client";
import { AppError } from "../../lib/errors";

export type ConnectionKind = "followers" | "following" | "mutuals" | "shared";
const UUID_RE = /^[0-9a-f-]{36}$/;

const enc = (at: string, id: string) =>
  Buffer.from(JSON.stringify({ at, id })).toString("base64url");
function dec(c: string | undefined): { at: string; id: string } | null {
  if (!c) return null;
  try {
    const v = JSON.parse(Buffer.from(c, "base64url").toString("utf8")) as {
      at?: unknown;
      id?: unknown;
    };
    if (
      typeof v.at === "string" &&
      typeof v.id === "string" &&
      UUID_RE.test(v.id) &&
      !Number.isNaN(Date.parse(v.at))
    )
      return { at: v.at, id: v.id };
  } catch {
    /* fall through */
  }
  throw new AppError("VALIDATION_ERROR", "That page link is no longer valid.");
}

/**
 * Follower / following / mutual / shared-connection lists with the viewer's own relationship to each
 * person. Callers decide whether the viewer may see the SUBJECT's lists (profile privacy); this function
 * only hides people who are inactive, unfinished or blocked either way with the viewer.
 *
 *  followers  people who follow `subject`            following  people `subject` follows
 *  mutuals    people who follow `subject` AND are followed back (subject = the viewer)
 *  shared     people followed by BOTH the viewer and `subject`
 */
export async function listConnections(
  db: Database,
  avatarUrl: (u: string, k: string | null) => string | null,
  viewer: string | null,
  kind: ConnectionKind,
  subject: string,
  cursor: string | undefined,
  limit: number,
): Promise<ConnectionsPage> {
  const cur = dec(cursor);
  let from: ReturnType<typeof sql>;
  let other: ReturnType<typeof sql>;
  let at: ReturnType<typeof sql>;
  if (kind === "followers") {
    from = sql`follows f`;
    other = sql`f.follower_id`;
    at = sql`f.created_at`;
  } else if (kind === "following") {
    from = sql`follows f`;
    other = sql`f.followee_id`;
    at = sql`f.created_at`;
  } else if (kind === "mutuals") {
    from = sql`follows f join follows back on back.follower_id = f.followee_id and back.followee_id = f.follower_id and back.status = 'active'`;
    other = sql`f.followee_id`;
    at = sql`f.created_at`;
  } else {
    if (!viewer) throw new AppError("UNAUTHENTICATED", "Please sign in.");
    from = sql`follows f join follows f2 on f2.followee_id = f.followee_id and f2.status = 'active'`;
    other = sql`f.followee_id`;
    at = sql`greatest(f.created_at, f2.created_at)`;
  }
  const base =
    kind === "followers"
      ? sql`f.followee_id = ${subject}`
      : kind === "following" || kind === "mutuals"
        ? sql`f.follower_id = ${subject}`
        : sql`f.follower_id = ${viewer} and f2.follower_id = ${subject}`;
  const blocked = viewer
    ? sql`and not exists(select 1 from blocks b where (b.blocker_id = ${viewer} and b.blocked_id = ${other})
                          or (b.blocker_id = ${other} and b.blocked_id = ${viewer}))`
    : sql``;
  const following = viewer
    ? sql`exists(select 1 from follows v where v.follower_id = ${viewer} and v.followee_id = ${other} and v.status = 'active')`
    : sql`false`;
  const followedBy = viewer
    ? sql`exists(select 1 from follows v where v.follower_id = ${other} and v.followee_id = ${viewer} and v.status = 'active')`
    : sql`false`;
  const res = await db.execute<{
    handle: string;
    display_name: string;
    avatar_key: string | null;
    uid: string;
    at: string;
    following: boolean;
    followed_by: boolean;
  }>(sql`
    select p.handle, p.display_name, p.avatar_key, ${other} as uid, ${at}::text as at,
           ${following} as following, ${followedBy} as followed_by
    from ${from}
    join profiles p on p.user_id = ${other}
    join users u on u.id = p.user_id
    where ${base} and f.status = 'active' and u.status = 'active' and p.onboarding_completed_at is not null
      ${blocked}
      ${cur ? sql`and (${at}, ${other}) < (${cur.at}::timestamptz, ${cur.id}::uuid)` : sql``}
    order by ${at} desc, ${other} desc
    limit ${limit + 1}`);
  const rows = res.rows.slice(0, limit);
  const last = rows[rows.length - 1];
  return {
    items: rows.map(
      (r): ConnectionCard => ({
        username: r.handle,
        displayName: r.display_name,
        avatarUrl: avatarUrl(r.handle, r.avatar_key),
        following: r.following,
        followedBy: r.followed_by,
        mutual: r.following && r.followed_by,
        isSelf: viewer !== null && r.uid === viewer,
      }),
    ),
    nextCursor: res.rows.length > limit && last ? enc(last.at, last.uid) : null,
  };
}

/** Remove someone from your followers (or decline a pending request) without blocking them. */
export async function removeFollower(
  db: Database,
  me: string,
  followerId: string,
): Promise<boolean> {
  const r = await db.execute(
    sql`delete from follows where follower_id = ${followerId} and followee_id = ${me}`,
  );
  return (r.rowCount ?? 0) > 0;
}
