import { sql } from "drizzle-orm";
import type { Database } from "../../db/client";
import { AppError } from "../../lib/errors";

/**
 * The one check behind "may I post or reply in this community": an ACTIVE member. Banned, left, pending
 * and invited people can read what their access allows but cannot add to the discussion. Used by posting
 * (express) and by every community action.
 */
export async function postingCommunity(
  db: Pick<Database, "execute">,
  me: string,
  slug: string,
): Promise<{ id: string; name: string; slug: string }> {
  const r = await db.execute<{ id: string; name: string; slug: string; status: string | null }>(sql`
    select c.id, c.name, c.slug, m.status from communities c
    left join community_members m on m.community_id = c.id and m.user_id = ${me}
    where c.slug = ${slug}`);
  const row = r.rows[0];
  if (!row) throw new AppError("NOT_FOUND", "That community doesn't exist.");
  if (row.status !== "active")
    throw new AppError("FORBIDDEN", "Join this community to take part in its discussions.");
  return { id: row.id, name: row.name, slug: row.slug };
}
