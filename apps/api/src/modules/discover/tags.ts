import { extractTags } from "@veya/shared";
import { sql } from "drizzle-orm";
import type { Database } from "../../db/client";
import { pgArray } from "../../lib/sql";

/** Replace a top-level post's hashtags with those in its text. Safe to call repeatedly. */
export async function syncTags(db: Database, postId: string, text: string | null | undefined) {
  const tags = extractTags(text);
  await db.execute(sql`delete from post_tags where post_id = ${postId}`);
  if (tags.length)
    await db.execute(
      sql`insert into post_tags (post_id, tag) select ${postId}, t from unnest(${pgArray(tags, "text")}) as t on conflict do nothing`,
    );
}
