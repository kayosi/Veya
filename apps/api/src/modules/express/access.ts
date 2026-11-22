import { type SQL, sql } from "drizzle-orm";

/**
 * THE single place that decides who may see a post. Every list, single-post read, media route and
 * report goes through `visibleSql`, so the rule cannot drift between endpoints.
 *
 * Aliases used by every query built on `POST_FROM`:
 *   x  = the post being read (a top-level post or a reply)
 *   p  = its ROOT post (x itself for a top-level post); audience lives here
 *   u/pr/up = the root author's account, profile and preferences
 *   ru = the author of x (differs from u for replies)
 *
 * A post is visible to a viewer when
 *   - the viewer wrote the root post (they always see their own, in any state), or
 *   - the root is published, its author's account is active and onboarded, nobody has blocked the other, and
 *       · audience = public and the author's profile visibility allows the viewer
 *         (public: anyone · members: any signed-in viewer · followers: an active follower), or
 *       · audience = followers and the viewer actively follows the author.
 *   Private posts are visible to their author only. A reply additionally needs its own author to be
 *   active and not blocked either way with the viewer.
 * Anonymous viewers (viewer = null) therefore only ever see public posts of public profiles.
 */
export const POST_FROM = sql`
  from posts x
  join posts p on p.id = coalesce(x.parent_id, x.id)
  join users u on u.id = p.author_id
  join profiles pr on pr.user_id = p.author_id
  join user_preferences up on up.user_id = p.author_id
  join users ru on ru.id = x.author_id`;

export function visibleSql(viewer: string | null): SQL {
  const blockedWith = (col: string) =>
    viewer
      ? sql`exists(select 1 from blocks b where (b.blocker_id = ${viewer} and b.blocked_id = ${sql.raw(col)})
                    or (b.blocker_id = ${sql.raw(col)} and b.blocked_id = ${viewer}))`
      : sql`false`;
  const follows = viewer
    ? sql`exists(select 1 from follows f where f.follower_id = ${viewer} and f.followee_id = p.author_id and f.status = 'active')`
    : sql`false`;
  const own = viewer ? sql`p.author_id = ${viewer}` : sql`false`;
  const signedIn = sql.raw(viewer ? "true" : "false");
  return sql`(
    ${own}
    or (
      p.status = 'published' and u.status = 'active' and pr.onboarding_completed_at is not null
      and not ${blockedWith("p.author_id")}
      and (
        (p.audience = 'public' and (
           up.profile_visibility = 'public'
           or (up.profile_visibility = 'members' and ${signedIn})
           or (up.profile_visibility = 'followers' and ${follows})))
        or (p.audience = 'followers' and ${follows})
      )
    )
  ) and (
    x.parent_id is null
    or (x.status = 'published' and ru.status = 'active' and not ${blockedWith("x.author_id")})
  )`;
}

/** Replies the viewer can actually see (blocked or removed authors excluded). */
export function replyCountSql(viewer: string | null): SQL {
  const notBlocked = viewer
    ? sql`and not exists(select 1 from blocks b where (b.blocker_id = ${viewer} and b.blocked_id = rr.author_id)
                          or (b.blocker_id = rr.author_id and b.blocked_id = ${viewer}))`
    : sql``;
  return sql`(select count(*)::int from posts rr join users rru on rru.id = rr.author_id
              where rr.parent_id = x.id and rr.status = 'published' and rru.status = 'active' ${notBlocked})`;
}
