import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { createdAt, primaryId, updatedAt } from "./conventions";
import { users } from "./identity";

/**
 * EXPRESS module. One table for everything people publish: text, voice (natural or musical) and video,
 * and replies (a post whose `parent_id` is the root post). Media bytes live in object storage; this table
 * holds only keys and metadata.
 */
export const posts = pgTable(
  "posts",
  {
    id: primaryId(),
    authorId: uuid("author_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** Replies point at the ROOT post (replies to replies attach to the same root). null = top-level. */
    parentId: uuid("parent_id").references((): AnyPgColumn => posts.id, { onDelete: "cascade" }),
    /** text | voice | video */
    kind: text("kind").notNull(),
    /** Text of a text post, or the caption of a voice/video post. */
    body: text("body"),
    /** public | followers | private. Top-level posts only; a reply is visible to whoever can see its root. */
    audience: text("audience"),
    /** draft | processing | published | failed */
    status: text("status").notNull(),
    failureReason: text("failure_reason"),
    voiceKey: text("voice_key"),
    voiceSeconds: integer("voice_seconds"),
    /** natural | musical. "musical" only ever comes from the voice engine's kept results. */
    voiceKind: text("voice_kind"),
    videoKey: text("video_key"),
    thumbKey: text("thumb_key"),
    videoSeconds: integer("video_seconds"),
    videoWidth: integer("video_width"),
    videoHeight: integer("video_height"),
    imageKey: text("image_key"),
    /** Client-generated id: a retried upload or publish returns the same post. */
    clientId: uuid("client_id"),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    editedAt: timestamp("edited_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check("posts_kind_check", sql`${t.kind} in ('text', 'voice', 'video')`),
    check("posts_status_check", sql`${t.status} in ('draft', 'processing', 'published', 'failed')`),
    check(
      "posts_audience_check",
      sql`${t.audience} is null or ${t.audience} in ('public', 'followers', 'private')`,
    ),
    check(
      "posts_voice_kind_check",
      sql`${t.voiceKind} is null or ${t.voiceKind} in ('natural', 'musical')`,
    ),
    check("posts_body_len_check", sql`${t.body} is null or char_length(${t.body}) <= 1000`),
    // Roots carry an audience, replies do not; drafts exist only as text roots; replies are always published.
    check(
      "posts_shape_check",
      sql`(${t.parentId} is null and ${t.audience} is not null)
          or (${t.parentId} is not null and ${t.audience} is null and ${t.status} = 'published' and ${t.kind} <> 'video')`,
    ),
    check(
      "posts_draft_check",
      sql`${t.status} <> 'draft' or (${t.kind} = 'text' and ${t.parentId} is null)`,
    ),
    check("posts_published_check", sql`${t.status} <> 'published' or ${t.publishedAt} is not null`),
    check(
      "posts_content_check",
      sql`(${t.kind} = 'text' and ${t.body} is not null)
          or (${t.kind} = 'voice' and (${t.status} <> 'published' or (${t.voiceKey} is not null and ${t.voiceSeconds} is not null and ${t.voiceKind} is not null)))
          or (${t.kind} = 'video' and (${t.status} <> 'published' or (${t.videoKey} is not null and ${t.thumbKey} is not null)))`,
    ),
    uniqueIndex("posts_client_dedupe_idx")
      .on(t.authorId, t.clientId)
      .where(sql`${t.clientId} is not null`),
    // Profile pages and "mine": an author's posts newest first.
    index("posts_author_idx").on(t.authorId, sql`${t.publishedAt} desc`, t.id),
    // The latest feed: published top-level posts, newest first.
    index("posts_latest_idx")
      .on(sql`${t.publishedAt} desc`, t.id)
      .where(sql`${t.parentId} is null and ${t.status} = 'published'`),
    // Replies of a post in conversation order.
    index("posts_replies_idx")
      .on(t.parentId, t.publishedAt, t.id)
      .where(sql`${t.parentId} is not null`),
    // Housekeeping: stuck/failed uploads.
    index("posts_stuck_idx").on(t.updatedAt).where(sql`${t.status} in ('processing', 'failed')`),
  ],
);
