import { sql } from "drizzle-orm";
import type { Database } from "../../db/client";

/** Anything that can run SQL: the database or a transaction. */
type Executor = Pick<Database, "execute">;

/** Blocking (either direction) ends any live invitation between the two people. */
export async function cancelPendingInvitations(db: Executor, a: string, b: string): Promise<void> {
  await db.execute(sql`
    update invitations set status = 'cancelled', responded_at = now(), updated_at = now()
    where status = 'pending'
      and ((sender_id = ${a} and recipient_id = ${b}) or (sender_id = ${b} and recipient_id = ${a}))`);
}

/**
 * Housekeeping, safe to run often (the purge script does). Marks overdue invitations expired and deletes
 * closed invitations older than 90 days (cooldowns only need the last 30).
 */
export async function maintainInvitations(
  db: Executor,
): Promise<{ expired: number; deleted: number }> {
  const expired = await db.execute(sql`
    update invitations set status = 'expired', updated_at = now()
    where status = 'pending' and expires_at <= now()`);
  const deleted = await db.execute(sql`
    delete from invitations
    where status <> 'pending' and updated_at < now() - interval '90 days'`);
  return { expired: expired.rowCount ?? 0, deleted: deleted.rowCount ?? 0 };
}
