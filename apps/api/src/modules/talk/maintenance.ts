import { sql } from "drizzle-orm";
import type { AppContext } from "../../lib/context";
import { maintainReports } from "./reports";

/**
 * Housekeeping for TALK, run by the purge script. Removes conversations nobody can reach any more (a
 * direct chat after one side's account was purged, a group with no active members) together with their
 * stored voice files, then applies report retention.
 */
export async function maintainTalk(ctx: Pick<AppContext, "db" | "storage">) {
  const orphans = await ctx.db.execute<{ id: string }>(sql`
    select c.id from conversations c
    where (c.kind = 'direct' and (select count(*) from conversation_members m where m.conversation_id = c.id) < 2)
       or (c.kind = 'group' and not exists (select 1 from conversation_members m where m.conversation_id = c.id and m.status = 'active'))`);
  for (const o of orphans.rows) {
    const keys = await ctx.db.execute<{ voice_key: string }>(
      sql`select voice_key from messages where conversation_id = ${o.id} and voice_key is not null`,
    );
    for (const k of keys.rows) await ctx.storage.delete(k.voice_key);
    await ctx.db.execute(sql`delete from conversations where id = ${o.id}`);
  }
  // Calls left "live" by a crash long ago.
  await ctx.db.execute(sql`
    update calls set status = 'ended', end_reason = 'failed', ended_at = now()
    where status <> 'ended' and created_at < now() - interval '6 hours'`);
  const reports = await maintainReports(ctx);
  return { conversationsRemoved: orphans.rows.length, ...reports };
}
