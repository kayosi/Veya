import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { createdAt, primaryId, updatedAt } from "./conventions";
import { users } from "./identity";

/** COMMUNITIES, NOTIFICATIONS and PUSH. See ADR 0017. */

export const communities = pgTable(
  "communities",
  {
    id: primaryId(),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    /** community | space (a space is capped at a small size). */
    kind: text("kind").notNull().default("community"),
    /** public | private */
    access: text("access").notNull().default("public"),
    maxMembers: integer("max_members").notNull(),
    /** [{title, body}] */
    rules: jsonb("rules").notNull().default(sql`'[]'::jsonb`),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check("communities_kind_check", sql`${t.kind} in ('community', 'space')`),
    check("communities_access_check", sql`${t.access} in ('public', 'private')`),
    check("communities_slug_check", sql`${t.slug} ~ '^[a-z0-9][a-z0-9-]{2,39}$'`),
    uniqueIndex("communities_slug_idx").on(t.slug),
    index("communities_created_idx").on(t.createdAt.desc()),
  ],
);

export const communityTopics = pgTable(
  "community_topics",
  {
    communityId: uuid("community_id")
      .notNull()
      .references(() => communities.id, { onDelete: "cascade" }),
    tag: text("tag").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.communityId, t.tag] }),
    index("community_topics_tag_idx").on(t.tag),
  ],
);

export const communityMembers = pgTable(
  "community_members",
  {
    communityId: uuid("community_id")
      .notNull()
      .references(() => communities.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** owner | moderator | member */
    role: text("role").notNull().default("member"),
    /** active | pending | invited | banned | left */
    status: text("status").notNull(),
    invitedBy: uuid("invited_by").references(() => users.id, { onDelete: "set null" }),
    /** Tell me about new discussions here. Off by default: no activity loop unless chosen. */
    notifyDiscussions: boolean("notify_discussions").notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    primaryKey({ columns: [t.communityId, t.userId] }),
    check("community_members_role_check", sql`${t.role} in ('owner', 'moderator', 'member')`),
    check(
      "community_members_status_check",
      sql`${t.status} in ('active', 'pending', 'invited', 'banned', 'left')`,
    ),
    index("community_members_user_idx").on(t.userId, t.status),
    index("community_members_comm_idx").on(t.communityId, t.status, t.createdAt),
    // Exactly one owner among active members.
    uniqueIndex("community_one_owner_idx")
      .on(t.communityId)
      .where(sql`${t.role} = 'owner' and ${t.status} = 'active'`),
  ],
);

/** Every moderator action is recorded, so power is accountable. Notes are short, never post content. */
export const communityModLog = pgTable(
  "community_mod_log",
  {
    id: primaryId(),
    communityId: uuid("community_id")
      .notNull()
      .references(() => communities.id, { onDelete: "cascade" }),
    actorId: uuid("actor_id").references(() => users.id, { onDelete: "set null" }),
    targetUserId: uuid("target_user_id").references(() => users.id, { onDelete: "set null" }),
    action: text("action").notNull(),
    note: text("note").notNull().default(""),
    createdAt: createdAt(),
  },
  (t) => [index("community_mod_log_idx").on(t.communityId, t.createdAt.desc())],
);

export const notifications = pgTable(
  "notifications",
  {
    id: primaryId(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    actorId: uuid("actor_id").references(() => users.id, { onDelete: "cascade" }),
    postId: uuid("post_id"),
    conversationId: uuid("conversation_id"),
    communityId: uuid("community_id").references(() => communities.id, { onDelete: "cascade" }),
    /** How many events are folded into this line. */
    count: integer("count").notNull().default(1),
    /** Collapses repeats while unread (e.g. every reaction to one post). */
    dedupeKey: text("dedupe_key"),
    data: jsonb("data").notNull().default(sql`'{}'::jsonb`),
    readAt: timestamp("read_at", { withTimezone: true }),
    /** Time of the latest event folded into this line: the ordering key. */
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
    createdAt: createdAt(),
  },
  (t) => [
    index("notifications_user_idx").on(t.userId, t.at.desc(), t.id.desc()),
    index("notifications_unread_idx").on(t.userId).where(sql`${t.readAt} is null`),
    uniqueIndex("notifications_collapse_idx")
      .on(t.userId, t.dedupeKey)
      .where(sql`${t.dedupeKey} is not null and ${t.readAt} is null`),
    index("notifications_kind_idx").on(t.kind, t.createdAt),
  ],
);

/** Web Push endpoints. Pushes carry no content, so no encryption keys are stored (ADR 0017). */
export const pushSubscriptions = pgTable(
  "push_subscriptions",
  {
    id: primaryId(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    endpoint: text("endpoint").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    lastSuccessAt: timestamp("last_success_at", { withTimezone: true }),
    failures: integer("failures").notNull().default(0),
  },
  (t) => [
    uniqueIndex("push_subscriptions_endpoint_idx").on(t.endpoint),
    index("push_subscriptions_user_idx").on(t.userId),
  ],
);
