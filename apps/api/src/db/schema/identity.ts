import { sql } from "drizzle-orm";
import { check, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { createdAt, deletedAt, primaryId, updatedAt } from "./conventions";

/**
 * IDENTITY module — the only tables in the foundation migration.
 *
 * `users` is deliberately minimal: it is the account anchor that every later table references.
 * Credentials / OAuth identities / email are NOT here yet because the authentication approach
 * is an open decision (docs/adr/0006-authentication-deferred.md). They arrive with the auth milestone
 * as separate tables, so this table will not need to be reshaped.
 */
export const users = pgTable(
  "users",
  {
    id: primaryId(),
    status: text("status").notNull().default("active"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => [check("users_status_check", sql`${t.status} in ('active', 'suspended', 'deactivated')`)],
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
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    // Handles are case-insensitive unique without needing the citext extension.
    uniqueIndex("profiles_handle_lower_uidx").on(sql`lower(${t.handle})`),
    check("profiles_handle_format_check", sql`${t.handle} ~ '^[a-z][a-z0-9_]{2,29}$'`),
    check(
      "profiles_display_name_length_check",
      sql`char_length(${t.displayName}) between 1 and 60`,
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
