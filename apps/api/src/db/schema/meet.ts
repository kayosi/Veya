import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { createdAt, primaryId, updatedAt } from "./conventions";
import { posts } from "./express";
import { users } from "./identity";

/** MEET module: availability signals and invitations. */

/**
 * Optional, consent-based availability. `shared = false` (the default) means NOTHING here is visible to
 * other people or used for matching. Rows are created lazily on first save.
 */
export const userAvailability = pgTable(
  "user_availability",
  {
    userId: uuid("user_id")
      .primaryKey()
      .references(() => users.id, { onDelete: "cascade" }),
    shared: boolean("shared").notNull().default(false),
    openToMeeting: boolean("open_to_meeting").notNull().default(false),
    openToGroups: boolean("open_to_groups").notNull().default(false),
    /** Interest slugs (max 3) the person would like to talk about. */
    topics: text("topics").array().notNull().default(sql`'{}'::text[]`),
    /** "Available for a conversation now" switches itself off at this time. */
    availableUntil: timestamp("available_until", { withTimezone: true }),
    /** Languages I want to meet people in. Empty = my profile languages. Private (used only for ranking). */
    preferredLanguages: text("preferred_languages").array().notNull().default(sql`'{}'::text[]`),
    preferSameCountry: boolean("prefer_same_country").notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check("user_availability_topics_check", sql`cardinality(${t.topics}) <= 3`),
    check("user_availability_langs_check", sql`cardinality(${t.preferredLanguages}) <= 8`),
    // Discovery looks for people who are sharing and available right now.
    index("user_availability_shared_idx")
      .on(t.availableUntil)
      .where(sql`${t.shared} and ${t.availableUntil} is not null`),
  ],
);

/** status: pending | accepted | declined | cancelled | expired. */
export const invitations = pgTable(
  "invitations",
  {
    id: primaryId(),
    senderId: uuid("sender_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    recipientId: uuid("recipient_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    status: text("status").notNull().default("pending"),
    /** Short optional note (≤ 140 chars, no links). */
    note: text("note"),
    /** Optional interest slug the invitation is about. */
    topic: text("topic"),
    /** The public post this invitation continues (set when someone asks to talk privately about it). */
    contextPostId: uuid("context_post_id").references(() => posts.id, { onDelete: "set null" }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    respondedAt: timestamp("responded_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check("invitations_no_self_check", sql`${t.senderId} <> ${t.recipientId}`),
    check(
      "invitations_status_check",
      sql`${t.status} in ('pending', 'accepted', 'declined', 'cancelled', 'expired')`,
    ),
    check("invitations_note_check", sql`${t.note} is null or char_length(${t.note}) <= 140`),
    // At most ONE live invitation per pair, in either direction (A→B and B→A cannot both be pending),
    // enforced by the database so concurrent requests cannot create duplicates.
    uniqueIndex("invitations_one_pending_per_pair")
      .on(
        sql`least(${t.senderId}, ${t.recipientId})`,
        sql`greatest(${t.senderId}, ${t.recipientId})`,
      )
      .where(sql`${t.status} = 'pending'`),
    index("invitations_recipient_idx").on(t.recipientId, t.status, t.createdAt.desc(), t.id.desc()),
    index("invitations_sender_idx").on(t.senderId, t.status, t.createdAt.desc(), t.id.desc()),
    // Daily-cap and cooldown lookups.
    index("invitations_sender_pair_idx").on(t.senderId, t.recipientId, t.createdAt.desc()),
    index("invitations_expiry_idx").on(t.expiresAt).where(sql`${t.status} = 'pending'`),
  ],
);
