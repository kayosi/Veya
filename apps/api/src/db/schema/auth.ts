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
import { createdAt, primaryId, updatedAt } from "./conventions";
import { users } from "./identity";

/**
 * AUTH module. Secrets never appear in `users`/`profiles`.
 * Every secret-like value here (session token, email token) is stored as a SHA-256 hash of a
 * 256-bit random value: a database leak does not yield usable tokens. Passwords are Argon2id.
 */

export const userCredentials = pgTable(
  "user_credentials",
  {
    userId: uuid("user_id")
      .primaryKey()
      .references(() => users.id, { onDelete: "cascade" }),
    /** Always stored lower-cased and trimmed. */
    email: text("email").notNull(),
    emailVerifiedAt: timestamp("email_verified_at", { withTimezone: true }),
    passwordHash: text("password_hash").notNull(),
    passwordChangedAt: timestamp("password_changed_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    /** We store that the person confirmed the minimum age, not their date of birth. */
    ageConfirmedAt: timestamp("age_confirmed_at", { withTimezone: true }).notNull(),
    termsAcceptedAt: timestamp("terms_accepted_at", { withTimezone: true }).notNull(),
    termsVersion: text("terms_version").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("user_credentials_email_uidx").on(t.email),
    check(
      "user_credentials_email_check",
      sql`${t.email} = lower(${t.email}) and char_length(${t.email}) <= 254`,
    ),
  ],
);

/** One-time email tokens: verify an address, reset a password, confirm an email change. */
export const authTokens = pgTable(
  "auth_tokens",
  {
    id: primaryId(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    tokenHash: text("token_hash").notNull(),
    /** Only for email_change: the address to switch to once confirmed. */
    newEmail: text("new_email"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("auth_tokens_hash_uidx").on(t.tokenHash),
    index("auth_tokens_user_kind_idx").on(t.userId, t.kind),
    check(
      "auth_tokens_kind_check",
      sql`${t.kind} in ('email_verify', 'password_reset', 'email_change')`,
    ),
  ],
);

/** Server-side, revocable sessions. The browser holds only the random token (HttpOnly cookie). */
export const sessions = pgTable(
  "sessions",
  {
    id: primaryId(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull(),
    createdAt: createdAt(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
    /** Absolute lifetime. */
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    /** Truncated for the "your devices" list; never the full header. */
    userAgent: text("user_agent"),
    /** Coarse network hint only (IPv4 /24, IPv6 /48). Never a full address. */
    ipHint: text("ip_hint"),
  },
  (t) => [
    uniqueIndex("sessions_token_hash_uidx").on(t.tokenHash),
    index("sessions_user_idx").on(t.userId),
  ],
);

/**
 * Brute-force protection keyed by a hash of the login identifier, so unknown and known accounts
 * behave identically. Complements the per-IP limiter (which cannot stop a distributed attack).
 */
export const authThrottle = pgTable("auth_throttle", {
  key: text("key").primaryKey(),
  failures: integer("failures").notNull().default(0),
  windowStartedAt: timestamp("window_started_at", { withTimezone: true }).notNull().defaultNow(),
  lockedUntil: timestamp("locked_until", { withTimezone: true }),
});

export type UserCredentials = typeof userCredentials.$inferSelect;
export type Session = typeof sessions.$inferSelect;
