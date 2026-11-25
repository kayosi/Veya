import { sql } from "drizzle-orm";
import { boolean, check, index, pgTable, primaryKey, text, uuid } from "drizzle-orm/pg-core";
import { createdAt, primaryId, updatedAt } from "./conventions";
import { users } from "./identity";

/** SOCIAL module (identity-level): preferences, interests, languages, follows, blocks. */

export const userPreferences = pgTable(
  "user_preferences",
  {
    userId: uuid("user_id")
      .primaryKey()
      .references(() => users.id, { onDelete: "cascade" }),
    /** Who may message me: everyone | following (people I follow) | nobody. */
    whoCanMessage: text("who_can_message").notNull().default("following"),
    /** Who may invite me to a conversation: everyone | following | nobody. */
    whoCanInvite: text("who_can_invite").notNull().default("everyone"),
    /** everyone | hidden. Hidden accounts never appear in discovery (the profile link still works per profile_visibility). */
    discoveryVisibility: text("discovery_visibility").notNull().default("everyone"),
    /** public (anyone) | members (signed-in only) | followers (approved followers only). */
    profileVisibility: text("profile_visibility").notNull().default("public"),
    /** off | country. Precise location is never collected. */
    locationSharing: text("location_sharing").notNull().default("off"),
    notifyNewFollower: boolean("notify_new_follower").notNull().default(true),
    notifyFollowRequest: boolean("notify_follow_request").notNull().default(true),
    notifyMessages: boolean("notify_messages").notNull().default(true),
    notifyInvites: boolean("notify_invites").notNull().default(true),
    /** Read receipts are mutual: they are shown only when both people have this on. */
    sendReadReceipts: boolean("send_read_receipts").notNull().default(true),
    /** Marketing/product email is opt-in. Security email cannot be switched off. */
    notifyProductEmail: boolean("notify_product_email").notNull().default(false),
    notifyReactions: boolean("notify_reactions").notNull().default(true),
    notifyReplies: boolean("notify_replies").notNull().default(true),
    notifyMentions: boolean("notify_mentions").notNull().default(true),
    notifyCommunity: boolean("notify_community").notNull().default(true),
    notifyReminders: boolean("notify_reminders").notNull().default(false),
    /** When true, usage events (impressions, plays, profile visits, return visits) are not recorded. */
    analyticsOptOut: boolean("analytics_opt_out").notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check(
      "user_prefs_message_check",
      sql`${t.whoCanMessage} in ('everyone', 'following', 'nobody')`,
    ),
    check("user_prefs_invite_check", sql`${t.whoCanInvite} in ('everyone', 'following', 'nobody')`),
    check("user_prefs_discovery_check", sql`${t.discoveryVisibility} in ('everyone', 'hidden')`),
    check(
      "user_prefs_profile_check",
      sql`${t.profileVisibility} in ('public', 'members', 'followers')`,
    ),
    check("user_prefs_location_check", sql`${t.locationSharing} in ('off', 'country')`),
  ],
);

export const interests = pgTable(
  "interests",
  {
    id: primaryId(),
    slug: text("slug").notNull().unique(),
    /** English label for now; translations arrive with the i18n milestone. */
    label: text("label").notNull(),
  },
  (t) => [check("interests_slug_check", sql`${t.slug} ~ '^[a-z][a-z0-9-]{1,39}$'`)],
);

export const userInterests = pgTable(
  "user_interests",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    interestId: uuid("interest_id")
      .notNull()
      .references(() => interests.id, { onDelete: "cascade" }),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.interestId] }),
    index("user_interests_interest_idx").on(t.interestId),
  ],
);

export const userLanguages = pgTable(
  "user_languages",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** BCP 47 language tag, e.g. "sw", "pt-BR". */
    languageCode: text("language_code").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.languageCode] }),
    index("user_languages_code_idx").on(t.languageCode),
    check("user_languages_code_check", sql`${t.languageCode} ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$'`),
  ],
);

/** status: active | pending (awaiting the followee's approval, for followers-only profiles). */
export const follows = pgTable(
  "follows",
  {
    followerId: uuid("follower_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    followeeId: uuid("followee_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    status: text("status").notNull().default("active"),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.followerId, t.followeeId] }),
    index("follows_followee_idx").on(t.followeeId, t.status, t.createdAt),
    index("follows_follower_idx").on(t.followerId, t.status, t.createdAt),
    check("follows_no_self_check", sql`${t.followerId} <> ${t.followeeId}`),
    check("follows_status_check", sql`${t.status} in ('active', 'pending')`),
  ],
);

export const blocks = pgTable(
  "blocks",
  {
    blockerId: uuid("blocker_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    blockedId: uuid("blocked_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.blockerId, t.blockedId] }),
    index("blocks_blocked_idx").on(t.blockedId),
    check("blocks_no_self_check", sql`${t.blockerId} <> ${t.blockedId}`),
  ],
);

export type Preferences = typeof userPreferences.$inferSelect;
