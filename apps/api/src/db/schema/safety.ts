import { sql } from "drizzle-orm";
import {
  check,
  index,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { createdAt, primaryId } from "./conventions";
import { users } from "./identity";

/** A person quietly hides another person's posts and notifications from themselves. Not a block: no one is told. */
export const userMutes = pgTable(
  "user_mutes",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    mutedId: uuid("muted_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.mutedId] }),
    check("user_mutes_self_check", sql`${t.userId} <> ${t.mutedId}`),
  ],
);

/**
 * Every moderation decision about a person or a post: the audit trail, the source of truth for restrictions
 * (an unexpired `restrict` that has not been reversed) and what the person sees under "Account standing".
 * kind: warn | restrict | suspend | remove_content.
 */
export const moderationActions = pgTable(
  "moderation_actions",
  {
    id: primaryId(),
    /** The report that led to it, if any. No FK: reports are deleted after a year, the decision stays. */
    reportId: uuid("report_id"),
    actorId: uuid("actor_id").references(() => users.id, { onDelete: "set null" }),
    targetUserId: uuid("target_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    postId: uuid("post_id"),
    kind: text("kind").notNull(),
    /** restrict only: posting | messaging | calls | invitations */
    scope: text("scope"),
    /** Shown to the person, plain words. */
    publicReason: text("public_reason").notNull(),
    /** Staff only. */
    internalNote: text("internal_note"),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    reversedAt: timestamp("reversed_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    check(
      "moderation_actions_kind_check",
      sql`${t.kind} in ('warn', 'restrict', 'suspend', 'remove_content')`,
    ),
    check(
      "moderation_actions_scope_check",
      sql`(${t.kind} = 'restrict') = (${t.scope} is not null)
          and (${t.scope} is null or ${t.scope} in ('posting', 'messaging', 'calls', 'invitations'))`,
    ),
    index("moderation_actions_target_idx").on(t.targetUserId, t.createdAt.desc()),
    index("moderation_actions_active_idx")
      .on(t.targetUserId, t.kind, t.scope)
      .where(sql`${t.reversedAt} is null`),
  ],
);

/** One appeal per decision. A different staff member than the one who acted decides it. */
export const appeals = pgTable(
  "appeals",
  {
    id: primaryId(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    actionId: uuid("action_id")
      .notNull()
      .references(() => moderationActions.id, { onDelete: "cascade" }),
    message: text("message").notNull(),
    /** open | upheld (decision stands) | overturned (decision reversed) */
    status: text("status").notNull().default("open"),
    decidedBy: uuid("decided_by").references(() => users.id, { onDelete: "set null" }),
    /** Shown to the person. */
    decisionNote: text("decision_note"),
    createdAt: createdAt(),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
  },
  (t) => [
    check("appeals_status_check", sql`${t.status} in ('open', 'upheld', 'overturned')`),
    check("appeals_message_check", sql`char_length(${t.message}) between 10 and 1000`),
    uniqueIndex("appeals_action_unique").on(t.actionId),
    index("appeals_status_idx").on(t.status, t.createdAt),
  ],
);
