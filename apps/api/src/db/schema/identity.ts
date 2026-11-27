import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { createdAt, deletedAt, primaryId, updatedAt } from "./conventions";

/**
 * IDENTITY module.
 *
 * `users` is deliberately minimal: it is the account anchor that every other table references.
 * Credentials, sessions and tokens live in separate tables (./auth.ts, ADR 0011) so that a query
 * that reads users can never accidentally select a password hash.
 *
 * status: active | suspended (moderation) | deactivated | pending_deletion (30-day grace, then purged).
 */
export const users = pgTable(
  "users",
  {
    id: primaryId(),
    status: text("status").notNull().default("active"),
    /** Set when the user asks to delete their account; the purge job hard-deletes after the grace period. */
    deletionRequestedAt: timestamp("deletion_requested_at", { withTimezone: true }),
    /** Staff only, granted from the command line (`pnpm staff:grant`), never through the API. */
    staffRole: text("staff_role"),
    /** Set with status 'suspended' for a time-limited suspension; null while suspended = until staff lift it. */
    suspendedUntil: timestamp("suspended_until", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => [
    check(
      "users_status_check",
      sql`${t.status} in ('active', 'suspended', 'deactivated', 'pending_deletion')`,
    ),
    check(
      "users_staff_role_check",
      sql`${t.staffRole} is null or ${t.staffRole} in ('moderator', 'admin')`,
    ),
  ],
);

/**
 * Public-facing identity. Location is coarse by design: country only. Precise location is
 * never stored by default (product rule); optional, permission-based discovery would be a
 * separate, explicitly consented feature.
 */
export const profiles = pgTable(
  "profiles",
  {
    userId: uuid("user_id")
      .primaryKey()
      .references(() => users.id, { onDelete: "cascade" }),
    handle: text("handle").notNull(),
    displayName: text("display_name").notNull(),
    bio: text("bio"),
    /** ISO 3166-1 alpha-2. Optional and user-controlled. */
    countryCode: text("country_code"),
    /** BCP 47 tag of the language the person mainly speaks. Fuller language data is the `languages` module. */
    primaryLanguage: text("primary_language"),
    /** IANA time zone, e.g. "Africa/Nairobi". */
    timeZone: text("time_zone"),
    /** Storage keys, never URLs: media is served through authorised API routes (ADR 0011). */
    avatarKey: text("avatar_key"),
    voiceIntroKey: text("voice_intro_key"),
    voiceIntroSeconds: integer("voice_intro_seconds"),
    /** natural = the person's own voice. musical = created with the optional musical voice engine. */
    voiceIntroKind: text("voice_intro_kind"),
    /** What the person is open to (friendship, language practice, …). Not dating by default. */
    openTo: text("open_to").array().notNull().default(sql`'{}'::text[]`),
    usernameChangedAt: timestamp("username_changed_at", { withTimezone: true }),
    /** Null until onboarding is finished. Incomplete profiles are not visible to other people. */
    onboardingCompletedAt: timestamp("onboarding_completed_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    // Handles are case-insensitive unique without needing the citext extension.
    uniqueIndex("profiles_handle_lower_uidx").on(sql`lower(${t.handle})`),
    // People search: prefix matches on handle and display name (LIKE 'abc%' needs text_pattern_ops).
    index("profiles_handle_prefix_idx").on(sql`${t.handle} text_pattern_ops`),
    index("profiles_display_prefix_idx").on(sql`lower(${t.displayName}) text_pattern_ops`),
    check("profiles_handle_format_check", sql`${t.handle} ~ '^[a-z][a-z0-9_]{2,29}$'`),
    check(
      "profiles_display_name_length_check",
      sql`char_length(${t.displayName}) between 1 and 60`,
    ),
    check(
      "profiles_voice_intro_kind_check",
      sql`${t.voiceIntroKind} is null or ${t.voiceIntroKind} in ('natural', 'musical')`,
    ),
    check(
      "profiles_voice_intro_consistent_check",
      sql`(${t.voiceIntroKey} is null) = (${t.voiceIntroKind} is null)`,
    ),
    check("profiles_bio_length_check", sql`${t.bio} is null or char_length(${t.bio}) <= 280`),
    check(
      "profiles_country_code_check",
      sql`${t.countryCode} is null or ${t.countryCode} ~ '^[A-Z]{2}$'`,
    ),
  ],
);

export type User = typeof users.$inferSelect;
export type NewUser = typeof users.$inferInsert;
export type Profile = typeof profiles.$inferSelect;
export type NewProfile = typeof profiles.$inferInsert;
