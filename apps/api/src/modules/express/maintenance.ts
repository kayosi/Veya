import { sql } from "drizzle-orm";
import type { AppContext } from "../../lib/context";

type Ctx = Pick<AppContext, "db" | "storage">;

async function dropKeys(ctx: Ctx, keys: (string | null)[] | null | undefined): Promise<void> {
  for (const k of keys ?? []) if (k) await ctx.storage.delete(k).catch(() => undefined);
}

/** Account purge: every post the person wrote (and replies under them) plus their files. */
export async function purgeAuthorPosts(ctx: Ctx, userId: string): Promise<number> {
  const gone = await ctx.db.execute<{ keys: (string | null)[] | null; n: number }>(sql`
    with doomed as (
      delete from posts where author_id = ${userId} or parent_id in (select id from posts where author_id = ${userId})
      returning voice_key, video_key, thumb_key, image_key)
    select (select array_agg(k) from doomed, lateral unnest(array[voice_key, video_key, thumb_key, image_key]) k) as keys,
           (select count(*)::int from doomed) as n`);
  await dropKeys(ctx, gone.rows[0]?.keys);
  return gone.rows[0]?.n ?? 0;
}

/** Uploads that never completed (failed, or stuck processing) are removed after a day. */
export async function maintainExpress(
  ctx: Ctx,
): Promise<{ stuckRemoved: number; removedPurged: number }> {
  const gone = await ctx.db.execute<{ keys: (string | null)[] | null; n: number }>(sql`
    with doomed as (
      delete from posts where status in ('failed', 'processing') and updated_at < now() - interval '1 day'
      returning video_key, thumb_key)
    select (select array_agg(k) from doomed, lateral unnest(array[video_key, thumb_key]) k) as keys,
           (select count(*)::int from doomed) as n`);
  await dropKeys(ctx, gone.rows[0]?.keys);
  // Posts staff removed are kept for the 30-day appeal window plus a month, then deleted with their files.
  const removed = await ctx.db.execute<{ keys: (string | null)[] | null; n: number }>(sql`
    with doomed as (
      delete from posts where status = 'removed' and updated_at < now() - interval '60 days'
      returning voice_key, video_key, thumb_key, image_key)
    select (select array_agg(k) from doomed, lateral unnest(array[voice_key, video_key, thumb_key, image_key]) k) as keys,
           (select count(*)::int from doomed) as n`);
  await dropKeys(ctx, removed.rows[0]?.keys);
  return { stuckRemoved: gone.rows[0]?.n ?? 0, removedPurged: removed.rows[0]?.n ?? 0 };
}
