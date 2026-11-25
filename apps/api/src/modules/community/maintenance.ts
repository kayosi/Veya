import { sql } from "drizzle-orm";
import type { AppContext } from "../../lib/context";

type Ctx = Pick<AppContext, "db" | "storage">;

/**
 * Account deletion: a community never ends up without an owner. The longest-standing moderator (else
 * member) inherits it; a community with nobody left is deleted together with its discussions' files.
 */
export async function releaseOwnedCommunities(ctx: Ctx, userId: string): Promise<number> {
  const owned = await ctx.db.execute<{ id: string }>(sql`
    select community_id as id from community_members where user_id = ${userId} and role = 'owner' and status = 'active'`);
  for (const c of owned.rows) {
    const heir = await ctx.db.execute<{ user_id: string }>(sql`
      select m.user_id from community_members m join users u on u.id = m.user_id
      where m.community_id = ${c.id} and m.status = 'active' and m.user_id <> ${userId} and u.status = 'active'
      order by case m.role when 'moderator' then 0 else 1 end, m.created_at limit 1`);
    const h = heir.rows[0]?.user_id;
    if (h) {
      await ctx.db.execute(
        sql`update community_members set role = 'member', status = 'left' where community_id = ${c.id} and user_id = ${userId}`,
      );
      await ctx.db.execute(
        sql`update community_members set role = 'owner', updated_at = now() where community_id = ${c.id} and user_id = ${h}`,
      );
      await ctx.db.execute(sql`
        insert into community_mod_log (community_id, actor_id, target_user_id, action, note)
        values (${c.id}, null, ${h}, 'transfer', 'owner account deleted')`);
    } else {
      const gone = await ctx.db.execute<{ keys: (string | null)[] | null }>(sql`
        select array_agg(k) as keys from posts x, lateral unnest(array[x.voice_key, x.video_key, x.thumb_key, x.image_key]) k
        where x.community_id = ${c.id} or x.parent_id in (select id from posts where community_id = ${c.id})`);
      for (const k of gone.rows[0]?.keys ?? [])
        if (k) await ctx.storage.delete(k).catch(() => undefined);
      await ctx.db.execute(sql`delete from communities where id = ${c.id}`);
    }
  }
  return owned.rows.length;
}
