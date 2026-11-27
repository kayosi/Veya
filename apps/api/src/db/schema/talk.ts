import { sql } from "drizzle-orm";
import {
  bigint,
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

/** TALK module: conversations, messages, calls, reports. */

export const conversations = pgTable(
  "conversations",
  {
    id: primaryId(),
    /** direct | group */
    kind: text("kind").notNull(),
    /** Group name. null for direct chats. */
    title: text("title"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    /** Direct chats only: "<smaller uuid>:<larger uuid>". One conversation per pair. */
    directKey: text("direct_key"),
    /**
     * Direct chats: both people have taken part, or it started from an accepted invitation. Until then the
     * first sender is limited and calls are not allowed. Always true for groups.
     */
    established: boolean("established").notNull().default(false),
    lastMessageAt: timestamp("last_message_at", { withTimezone: true }).notNull().defaultNow(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check("conversations_kind_check", sql`${t.kind} in ('direct', 'group')`),
    check(
      "conversations_shape_check",
      sql`(${t.kind} = 'direct' and ${t.directKey} is not null and ${t.title} is null)
          or (${t.kind} = 'group' and ${t.directKey} is null and ${t.title} is not null)`,
    ),
    uniqueIndex("conversations_direct_key_idx")
      .on(t.directKey)
      .where(sql`${t.directKey} is not null`),
  ],
);

export const conversationMembers = pgTable(
  "conversation_members",
  {
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** owner | admin | member (direct chats: member). */
    role: text("role").notNull().default("member"),
    /** active | invited | left | removed */
    status: text("status").notNull().default("active"),
    invitedBy: uuid("invited_by").references(() => users.id, { onDelete: "set null" }),
    /** Messages with seq <= joined_seq were sent before this person joined and are never shown to them. */
    joinedSeq: bigint("joined_seq", { mode: "number" }).notNull().default(0),
    /** "Clear conversation": messages with seq <= cleared_seq are hidden from this person. */
    clearedSeq: bigint("cleared_seq", { mode: "number" }).notNull().default(0),
    lastReadSeq: bigint("last_read_seq", { mode: "number" }).notNull().default(0),
    muted: boolean("muted").notNull().default(false),
    archived: boolean("archived").notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    primaryKey({ columns: [t.conversationId, t.userId] }),
    check("conversation_members_role_check", sql`${t.role} in ('owner', 'admin', 'member')`),
    check(
      "conversation_members_status_check",
      sql`${t.status} in ('active', 'invited', 'left', 'removed')`,
    ),
    // "My conversations" and "who is in this one".
    index("conversation_members_user_idx").on(t.userId, t.status, t.conversationId),
    index("conversation_members_conv_idx").on(t.conversationId, t.status),
  ],
);

export const messages = pgTable(
  "messages",
  {
    id: primaryId(),
    /** Global, gap-tolerant, strictly increasing: the ordering and paging key (cursor). */
    seq: bigint("seq", { mode: "number" }).generatedAlwaysAsIdentity().notNull(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    senderId: uuid("sender_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** text | voice */
    kind: text("kind").notNull(),
    body: text("body"),
    /** Object-storage key of the processed audio (never exposed; served only through an authorised route). */
    voiceKey: text("voice_key"),
    voiceSeconds: integer("voice_seconds"),
    /** natural | musical. "musical" is only ever set for audio that came from the voice engine. */
    voiceKind: text("voice_kind"),
    /** Client-generated id so a retry after a dropped connection cannot create a duplicate. */
    clientId: uuid("client_id"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    /** sender | admin */
    deletedBy: text("deleted_by"),
    createdAt: createdAt(),
  },
  (t) => [
    check("messages_kind_check", sql`${t.kind} in ('text', 'voice')`),
    check(
      "messages_content_check",
      sql`(${t.deletedAt} is not null)
          or (${t.kind} = 'text' and ${t.body} is not null and char_length(${t.body}) <= 2000 and ${t.voiceKey} is null)
          or (${t.kind} = 'voice' and ${t.voiceKey} is not null and ${t.voiceSeconds} between 1 and 120
              and ${t.voiceKind} in ('natural', 'musical') and ${t.body} is null)`,
    ),
    check(
      "messages_deleted_by_check",
      sql`${t.deletedBy} is null or ${t.deletedBy} in ('sender', 'admin')`,
    ),
    uniqueIndex("messages_seq_idx").on(t.seq),
    index("messages_conv_seq_idx").on(t.conversationId, t.seq.desc()),
    uniqueIndex("messages_client_dedupe_idx")
      .on(t.conversationId, t.senderId, t.clientId)
      .where(sql`${t.clientId} is not null`),
    index("messages_sender_idx").on(t.senderId),
  ],
);

/** "Delete for me": hides one message from one person only. */
export const messageHides = pgTable(
  "message_hides",
  {
    messageId: uuid("message_id")
      .notNull()
      .references(() => messages.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.messageId, t.userId] })],
);

/** status: ringing | active | ended. end_reason is set when ended. */
export const calls = pgTable(
  "calls",
  {
    id: primaryId(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    callerId: uuid("caller_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    calleeId: uuid("callee_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    status: text("status").notNull().default("ringing"),
    endReason: text("end_reason"),
    endedBy: uuid("ended_by").references(() => users.id, { onDelete: "set null" }),
    answeredAt: timestamp("answered_at", { withTimezone: true }),
    /** First time a client reported a working media connection. */
    connectedAt: timestamp("connected_at", { withTimezone: true }),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    check("calls_status_check", sql`${t.status} in ('ringing', 'active', 'ended')`),
    check(
      "calls_reason_check",
      sql`${t.endReason} is null or ${t.endReason} in ('completed', 'declined', 'cancelled', 'missed', 'busy', 'failed', 'network')`,
    ),
    check("calls_distinct_check", sql`${t.callerId} <> ${t.calleeId}`),
    check("calls_ended_check", sql`(${t.status} = 'ended') = (${t.endedAt} is not null)`),
    index("calls_caller_idx").on(t.callerId, t.createdAt.desc()),
    index("calls_callee_idx").on(t.calleeId, t.createdAt.desc()),
    // A person can be in at most one live (ringing or active) call: enforced by the database.
    uniqueIndex("calls_one_live_caller").on(t.callerId).where(sql`${t.status} <> 'ended'`),
    uniqueIndex("calls_one_live_callee").on(t.calleeId).where(sql`${t.status} <> 'ended'`),
    index("calls_conv_idx").on(t.conversationId, t.createdAt.desc()),
  ],
);

/** User reports. A snapshot is kept so evidence survives the content being deleted. */
export const reports = pgTable(
  "reports",
  {
    id: primaryId(),
    reporterId: uuid("reporter_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** user | message | conversation */
    targetType: text("target_type").notNull(),
    targetUserId: uuid("target_user_id").references(() => users.id, { onDelete: "set null" }),
    messageId: uuid("message_id"),
    conversationId: uuid("conversation_id"),
    /** Reported post (no FK: the report must outlive a deleted post). */
    postId: uuid("post_id"),
    reason: text("reason").notNull(),
    details: text("details"),
    snapshot: jsonb("snapshot"),
    /** Storage key of a copy of a reported voice message. Deleted with the report (90 days). */
    evidenceKey: text("evidence_key"),
    /** open | reviewed | actioned | dismissed (no moderation tooling yet). */
    status: text("status").notNull().default("open"),
    /** normal | high | urgent. Set from the reason when the report is created; the queue is read urgent first. */
    priority: text("priority").notNull().default("normal"),
    resolvedBy: uuid("resolved_by").references(() => users.id, { onDelete: "set null" }),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    check("reports_priority_check", sql`${t.priority} in ('normal', 'high', 'urgent')`),
    check(
      "reports_target_check",
      sql`${t.targetType} in ('user', 'message', 'conversation', 'post')`,
    ),
    check(
      "reports_status_check",
      sql`${t.status} in ('open', 'reviewed', 'actioned', 'dismissed')`,
    ),
    check("reports_details_check", sql`${t.details} is null or char_length(${t.details}) <= 500`),
    index("reports_status_idx").on(t.status, t.createdAt.desc()),
    index("reports_queue_idx").on(t.priority, t.createdAt).where(sql`${t.status} = 'open'`),
    index("reports_reporter_idx").on(t.reporterId, t.createdAt.desc()),
  ],
);
