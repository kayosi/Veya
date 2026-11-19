import { eq, sql } from "drizzle-orm";
import type { Database } from "../../db/client";
import { authThrottle } from "../../db/schema";
import { AppError } from "../../lib/errors";

const WINDOW_MINUTES = 15;
const MAX_FAILURES = 8;
const LOCK_MINUTES = 15;

/** Throws RATE_LIMITED while the key is locked. Same behaviour for known and unknown accounts. */
export async function assertNotLocked(db: Database, key: string): Promise<void> {
  const [row] = await db
    .select({ lockedUntil: authThrottle.lockedUntil })
    .from(authThrottle)
    .where(eq(authThrottle.key, key));
  if (row?.lockedUntil && row.lockedUntil.getTime() > Date.now()) {
    throw new AppError(
      "RATE_LIMITED",
      "Too many attempts. Please wait a few minutes and try again.",
    );
  }
}

export async function recordFailure(db: Database, key: string): Promise<void> {
  await db.execute(sql`
    insert into auth_throttle (key, failures, window_started_at)
    values (${key}, 1, now())
    on conflict (key) do update set
      failures = case when auth_throttle.window_started_at < now() - make_interval(mins => ${WINDOW_MINUTES})
                      then 1 else auth_throttle.failures + 1 end,
      window_started_at = case when auth_throttle.window_started_at < now() - make_interval(mins => ${WINDOW_MINUTES})
                      then now() else auth_throttle.window_started_at end,
      locked_until = case when (case when auth_throttle.window_started_at < now() - make_interval(mins => ${WINDOW_MINUTES})
                      then 1 else auth_throttle.failures + 1 end) >= ${MAX_FAILURES}
                      then now() + make_interval(mins => ${LOCK_MINUTES}) else auth_throttle.locked_until end
  `);
}

export async function clearFailures(db: Database, key: string): Promise<void> {
  await db.delete(authThrottle).where(eq(authThrottle.key, key));
}
