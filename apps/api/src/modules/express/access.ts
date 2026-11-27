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
 *   · audience = community and the community is public, or the viewer is an active member of it.
 *   Private posts are visible to their author only. A reply additionally needs its own author to be
 *   active and not blocked either way with the viewer.
 * Anonymous viewers (viewer = null) therefore only ever see public posts of public profiles.
 */
export const POST_JOINS = sql`
  join posts p on p.id = coalesce(x.parent_id, x.id)
  join users u on u.id = p.author_id
  join profiles pr on pr.user_id = p.author_id
  join user_preferences up on up.user_id = p.author_id
  join users ru on ru.id = x.author_id
  left join communities pc on pc.id = p.community_id`;
export const POST_FROM = sql`from posts x ${POST_JOINS}`;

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
  // A community discussion: anyone may read a public community's; a private one's only its active members.
  const inCommunity = viewer
    ? sql`or exists(select 1 from community_members cm where cm.community_id = p.community_id
                    and cm.user_id = ${viewer} and cm.status = 'active')`
    : sql``;
  const signedIn = sql.raw(viewer ? "true" : "false");
  // A post staff removed is gone for everyone, its author included (they see why under Account standing).
  return sql`(
    (${own} and p.status <> 'removed')
    or (
      p.status = 'published' and u.status = 'active' and pr.onboarding_completed_at is not null
      and not ${blockedWith("p.author_id")}
      and (
        (p.audience = 'public' and (
           up.profile_visibility = 'public'
           or (up.profile_visibility = 'members' and ${signedIn})
           or (up.profile_visibility = 'followers' and ${follows})))
        or (p.audience = 'followers' and ${follows})
        or (p.audience = 'community' and (pc.access = 'public' ${inCommunity}))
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

const PROFILE_OK = (viewer: string | null, userCol: string) => {
  const u = sql.raw(userCol);
  const follows = viewer
    ? sql`exists(select 1 from follows f where f.follower_id = ${viewer} and f.followee_id = ${u} and f.status = 'active')`
    : sql`false`;
  return follows;
};

/**
 * The person who shared (reposted) an item must themselves be visible to the viewer: active, onboarded,
 * not blocked either way, and their profile visibility must allow the viewer. Otherwise a private
 * profile's activity would leak through its reposts.
 */
export function reposterVisibleSql(viewer: string | null): SQL {
  const blocked = viewer
    ? sql`exists(select 1 from blocks b where (b.blocker_id = ${viewer} and b.blocked_id = it.reposter_id)
                  or (b.blocker_id = it.reposter_id and b.blocked_id = ${viewer}))`
    : sql`false`;
  const signedIn = sql.raw(viewer ? "true" : "false");
  const self = viewer ? sql`it.reposter_id = ${viewer}` : sql`false`;
  return sql`(it.reposter_id is null or ${self} or exists(
    select 1 from users rpu
      join profiles rpp on rpp.user_id = rpu.id
      join user_preferences rpup on rpup.user_id = rpu.id
    where rpu.id = it.reposter_id and rpu.status = 'active' and rpp.onboarding_completed_at is not null
      and not ${blocked}
      and (rpup.profile_visibility = 'public'
           or (rpup.profile_visibility = 'members' and ${signedIn})
           or (rpup.profile_visibility = 'followers' and ${PROFILE_OK(viewer, "it.reposter_id")}))))`;
}

/** Reaction/repost/relationship columns for a post row, computed for one viewer. */
export function engagementColsSql(viewer: string | null): SQL {
  const notBlocked = (col: string) =>
    viewer
      ? sql`and not exists(select 1 from blocks b where (b.blocker_id = ${viewer} and b.blocked_id = ${sql.raw(col)})
                            or (b.blocker_id = ${sql.raw(col)} and b.blocked_id = ${viewer}))`
      : sql``;
  const follow = viewer
    ? sql`exists(select 1 from follows f where f.follower_id = ${viewer} and f.followee_id = p.author_id and f.status = 'active')`
    : sql`false`;
  return sql`
    (select coalesce(jsonb_object_agg(q.kind, q.n), '{}'::jsonb) from (
       select pr.kind, count(*)::int as n from post_reactions pr join users pu on pu.id = pr.user_id
       where pr.post_id = x.id and pu.status = 'active' ${notBlocked("pr.user_id")} group by pr.kind) q) as reactions,
    ${viewer ? sql`(select kind from post_reactions where post_id = x.id and user_id = ${viewer})` : sql`null::text`} as my_reaction,
    (select count(*)::int from reposts rp join users rpu on rpu.id = rp.user_id
       where rp.post_id = x.id and rpu.status = 'active' ${notBlocked("rp.user_id")}) as repost_count,
    ${viewer ? sql`exists(select 1 from reposts where post_id = x.id and user_id = ${viewer})` : sql`false`} as i_reposted,
    ${viewer ? sql`(select status from follows f where f.follower_id = ${viewer} and f.followee_id = x.author_id)` : sql`null::text`} as author_follow,
    (case
       when ${sql.raw(viewer ? "false" : "true")} then false
       when x.status <> 'published' then false
       when p.author_id = ${viewer} then true
       when p.community_id is not null then exists(select 1 from community_members cm
         where cm.community_id = p.community_id and cm.user_id = ${viewer} and cm.status = 'active')
       when p.reply_policy = 'everyone' then true
       when p.reply_policy = 'followers' then ${follow}
       else false end) as can_reply`;
}
