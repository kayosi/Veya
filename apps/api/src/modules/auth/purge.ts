import { and, eq, lt, sql } from "drizzle-orm";
import { authThrottle, authTokens, profiles, users } from "../../db/schema";
import type { AppContext } from "../../lib/context";
import { releaseOwnedCommunities } from "../community/maintenance";
import { createAnalyticsService } from "../discover/analytics";
import { purgeAuthorPosts } from "../express/maintenance";
import { purgeDeadSessions } from "./session";

const DAY = 86_400_000;

/**
 * Permanently deletes accounts whose grace period has ended: database rows (everything cascades from
 * `users`) AND the stored photo / voice introduction files. Also removes expired tokens, dead sessions
 * and stale throttle rows. Run it on a schedule (daily is plenty); it is safe to run repeatedly.
 */
export async function purgeAccounts(
  ctx: Pick<AppContext, "db" | "env" | "storage" | "log">,
  now = new Date(),
) {
  const cutoff = new Date(now.getTime() - ctx.env.DELETION_GRACE_DAYS * DAY);
  const due = await ctx.db
    .select({ id: users.id, avatar: profiles.avatarKey, voice: profiles.voiceIntroKey })
    .from(users)
    .leftJoin(profiles, eq(profiles.userId, users.id))
    .where(and(eq(users.status, "pending_deletion"), lt(users.deletionRequestedAt, cutoff)));

  for (const u of due) {
    for (const key of [u.avatar, u.voice]) if (key) await ctx.storage.delete(key);
    // Their voice messages go with them (the other person loses those messages too: docs/talk.md).
    const sent = await ctx.db.execute<{ voice_key: string }>(
      sql`select voice_key from messages where sender_id = ${u.id} and voice_key is not null`,
    );
    for (const m of sent.rows) await ctx.storage.delete(m.voice_key);
    // Their public posts, replies and videos go with them.
    await releaseOwnedCommunities(ctx, u.id);
    await purgeAuthorPosts(ctx, u.id);
    await ctx.db.delete(users).where(eq(users.id, u.id));
  }
  await ctx.db.delete(authTokens).where(lt(authTokens.expiresAt, new Date(now.getTime() - DAY)));
  await ctx.db
    .delete(authThrottle)
    .where(
      sql`${authThrottle.windowStartedAt} < now() - interval '1 day' and (${authThrottle.lockedUntil} is null or ${authThrottle.lockedUntil} < now())`,
    );
  await purgeDeadSessions(ctx.db);
  await createAnalyticsService(ctx.db).purge();
  await ctx.db.execute(sql`
    delete from notifications
    where (read_at is not null and read_at < now() - interval '90 days') or created_at < now() - interval '180 days'`);
  ctx.log.info({ accountsDeleted: due.length }, "purge complete");
  return { accountsDeleted: due.length };
}
