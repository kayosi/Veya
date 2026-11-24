import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  uuid,
} from "drizzle-orm/pg-core";
import { posts } from "./express";
import { users } from "./identity";

/**
 * DISCOVER module: hashtags and privacy-minimal analytics.
 *
 * Data minimisation: counters are AGGREGATES per post and day (no user, no IP, no device). `event_seen`
 * exists only to stop one person inflating a counter; it is purged after two days (see maintenance).
 */

/** Hashtags of a top-level post, normalised (lower-case NFKC). Written with the post, removed with it. */
export const postTags = pgTable(
  "post_tags",
  {
    postId: uuid("post_id")
      .notNull()
      .references(() => posts.id, { onDelete: "cascade" }),
    tag: text("tag").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.postId, t.tag] }),
    index("post_tags_tag_idx").on(t.tag, t.postId),
    check("post_tags_len_check", sql`char_length(${t.tag}) between 2 and 40`),
  ],
);

/** Daily aggregate counters of what happened to a post. Used for author insights and ranking. */
export const postStatsDaily = pgTable(
  "post_stats_daily",
  {
    postId: uuid("post_id")
      .notNull()
      .references(() => posts.id, { onDelete: "cascade" }),
    day: date("day").notNull(),
    impressions: integer("impressions").notNull().default(0),
    plays: integer("plays").notNull().default(0),
    completions: integer("completions").notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.postId, t.day] }),
    index("post_stats_day_idx").on(t.day),
    check(
      "post_stats_nonneg_check",
      sql`${t.impressions} >= 0 and ${t.plays} >= 0 and ${t.completions} >= 0`,
    ),
  ],
);

/** Transient de-duplication: one count per person, kind and subject per day. Purged after two days. */
export const eventSeen = pgTable(
  "event_seen",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    subjectId: uuid("subject_id").notNull(),
    day: date("day").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.kind, t.subjectId, t.day] }),
    index("event_seen_day_idx").on(t.day),
    check(
      "event_seen_kind_check",
      sql`${t.kind} in ('impression', 'play', 'complete', 'profile_visit')`,
    ),
  ],
);

/** Aggregate profile visits (who visited is not recorded). */
export const profileVisitsDaily = pgTable(
  "profile_visits_daily",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    day: date("day").notNull(),
    visits: integer("visits").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.userId, t.day] })],
);

/** The days a signed-in person used VEYA: the only record needed to measure return visits. */
export const activityDays = pgTable(
  "activity_days",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    day: date("day").notNull(),
    /** True when the person had also been active on an earlier day (a return, not a first visit). */
    returning: boolean("returning").notNull().default(false),
  },
  (t) => [primaryKey({ columns: [t.userId, t.day] }), index("activity_days_day_idx").on(t.day)],
);
