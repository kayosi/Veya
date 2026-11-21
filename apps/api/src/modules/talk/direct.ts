import { sql } from "drizzle-orm";
import type { Database } from "../../db/client";
import { directKey } from "./core";

type Executor = Pick<Database, "execute">;

/**
 * Finds or creates the single direct conversation between two people (unique `direct_key`), makes sure
 * both have a member row, and optionally marks it established. Safe to call concurrently.
 */
export async function ensureDirectConversation(
  db: Executor,
  a: string,
  b: string,
  established: boolean,
): Promise<string> {
  const key = directKey(a, b);
  const created = await db.execute<{ id: string }>(sql`
    insert into conversations (kind, direct_key, established)
    values ('direct', ${key}, ${established})
    on conflict (direct_key) where direct_key is not null do update
      set established = conversations.established or excluded.established
    returning id`);
  const id = (created.rows[0] as { id: string }).id;
  await db.execute(sql`
    insert into conversation_members (conversation_id, user_id, role, status)
    values (${id}, ${a}, 'member', 'active'), (${id}, ${b}, 'member', 'active')
    on conflict (conversation_id, user_id) do nothing`);
  return id;
}
