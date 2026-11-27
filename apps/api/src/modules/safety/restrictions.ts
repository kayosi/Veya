import type { RestrictionScope } from "@veya/shared";
import { sql } from "drizzle-orm";
import type { Database } from "../../db/client";
import { AppError } from "../../lib/errors";

const WORDS: Record<RestrictionScope, string> = {
  posting: "share posts or replies",
  messaging: "send messages",
  calls: "make calls",
  invitations: "send conversation invitations",
};

/**
 * Refuses an action while the person has an unexpired, unreversed restriction for that scope. Called at the
 * start of every entry point that creates something other people receive. Cheap: one indexed lookup.
 */
export async function assertAllowed(
  db: Database,
  userId: string,
  scope: RestrictionScope,
): Promise<void> {
  const r = await db.execute<{ expires_at: Date }>(sql`
    select expires_at from moderation_actions
    where target_user_id = ${userId} and kind = 'restrict' and scope = ${scope}
      and reversed_at is null and expires_at > now()
    order by expires_at desc limit 1`);
  const row = r.rows[0];
  if (!row) return;
  const until = new Date(row.expires_at).toISOString().slice(0, 10);
  throw new AppError(
    "FORBIDDEN",
    `Your account is restricted from being able to ${WORDS[scope]} until ${until}. See Account standing in Settings for the reason and how to appeal.`,
  );
}
