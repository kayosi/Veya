import { z } from "zod";
import type { PersonCard, VoiceIntroDto } from "./identity";

/** TALK: private messaging, groups, live voice calls, reports. Contracts shared by API and web. */

// ── Limits ───────────────────────────────────────────────────────────────
export const MESSAGE_MAX_CHARS = 2000;
export const MAX_VOICE_MESSAGE_SECONDS = 120;
export const MAX_GROUP_MEMBERS = 10; // active + invited: "small private groups"
export const GROUP_TITLE_MAX = 60;
export const UNESTABLISHED_MESSAGE_CAP = 3; // messages a sender may send before the other person has replied
export const CALL_RING_SECONDS = 45;
export const CALL_MAX_UNANSWERED_PER_HOUR = 3; // to the same person
export const SIGNAL_MAX_BYTES = 16 * 1024;
export const REPORT_DETAILS_MAX = 500;

const FORBIDDEN_INVISIBLE = /[\p{Cc}​-‏‪-‮⁠-⁤⁦-⁩﻿]/u;
// Control characters are allowed in message bodies only as ordinary line breaks and tabs.
// biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting control characters is the point
const BODY_FORBIDDEN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f​-‏‪-‮⁠-⁤⁦-⁩﻿]/u;

export const messageBodySchema = z
  .string()
  .max(MESSAGE_MAX_CHARS * 2) // cheap guard before the trim
  .transform((s) => s.trim())
  .pipe(
    z
      .string()
      .min(1, "Write something first.")
      .max(MESSAGE_MAX_CHARS, `Keep it under ${MESSAGE_MAX_CHARS} characters.`)
      .refine((v) => !BODY_FORBIDDEN.test(v), "That message contains characters we can't allow."),
  );

export const clientIdSchema = z.uuid();
const username = z.string().min(1).max(40);

export const sendTextSchema = z
  .object({ body: messageBodySchema, clientId: clientIdSchema })
  .strict();
export const importVoiceMessageSchema = z
  .object({ savedId: z.string().regex(/^[0-9a-f]{32}$/), clientId: clientIdSchema })
  .strict();

export const startDirectSchema = z.object({ username }).strict();
export const createGroupSchema = z
  .object({
    title: z
      .string()
      .trim()
      .min(1)
      .max(GROUP_TITLE_MAX)
      .refine((v) => !FORBIDDEN_INVISIBLE.test(v), "That name contains characters we can't allow."),
    usernames: z
      .array(username)
      .min(1)
      .max(MAX_GROUP_MEMBERS - 1),
  })
  .strict();
export const renameGroupSchema = createGroupSchema.pick({ title: true }).strict();
export const addMemberSchema = z.object({ username }).strict();
export const setRoleSchema = z.object({ role: z.enum(["admin", "member"]) }).strict();
export const conversationSettingsSchema = z
  .object({ muted: z.boolean(), archived: z.boolean() })
  .partial()
  .strict();
export const markReadSchema = z.object({ upToSeq: z.number().int().min(0).optional() }).strict();

export const deleteScopeSchema = z.enum(["me", "everyone"]);

export const REPORT_REASONS = [
  "harassment",
  "spam",
  "hate",
  "sexual_content",
  "violence_or_threats",
  "impersonation",
  "voice_impersonation",
  "non_consensual_recording",
  "self_harm",
  "underage",
  "other",
] as const;
export type ReportReason = (typeof REPORT_REASONS)[number];
export const createReportSchema = z
  .object({
    target: z.enum(["user", "message", "conversation", "post"]),
    /** username for "user"; message id for "message"; conversation id for "conversation". */
    id: z.string().min(1).max(64),
    reason: z.enum(REPORT_REASONS),
    details: z.string().trim().max(REPORT_DETAILS_MAX).optional(),
    /** Also block the person. */
    block: z.boolean().optional(),
  })
  .strict();

// ── Live-call signaling (WebSocket, client → server) ─────────────────────
export const signalMessageSchema = z
  .object({
    type: z.literal("call.signal"),
    callId: z.uuid(),
    data: z.union([
      z.object({ kind: z.literal("offer"), sdp: z.string().max(SIGNAL_MAX_BYTES) }).strict(),
      z.object({ kind: z.literal("answer"), sdp: z.string().max(SIGNAL_MAX_BYTES) }).strict(),
      z
        .object({
          kind: z.literal("ice"),
          candidate: z.string().max(2048),
          sdpMid: z.string().max(64).nullable().optional(),
          sdpMLineIndex: z.number().int().min(0).max(64).nullable().optional(),
        })
        .strict(),
      z.object({ kind: z.literal("restart") }).strict(),
    ]),
  })
  .strict();
export const callEventSchema = z
  .object({
    type: z.enum(["call.connected", "call.reconnecting", "call.reconnected"]),
    callId: z.uuid(),
  })
  .strict();
export const clientFrameSchema = z.union([
  signalMessageSchema,
  callEventSchema,
  z.object({ type: z.literal("ping") }).strict(),
]);
export type SignalData = z.infer<typeof signalMessageSchema>["data"];

// ── Responses ────────────────────────────────────────────────────────────
export type MemberRole = "owner" | "admin" | "member";
export type MemberStatus = "active" | "invited" | "left" | "removed";

export interface MemberDto {
  person: PersonCard;
  role: MemberRole;
  status: MemberStatus;
}
export interface MessageDto {
  id: string;
  seq: number;
  conversationId: string;
  sender: PersonCard;
  mine: boolean;
  kind: "text" | "voice";
  /** null for a deleted message and for voice messages. */
  body: string | null;
  voice: { url: string; seconds: number; kind: "natural" | "musical" } | null;
  createdAt: string;
  /** Set when the message was deleted for everyone (content is gone). */
  deleted: null | { by: "sender" | "admin" };
  /** My messages in one-to-one chats only, and only if both people share read receipts. */
  read: boolean | null;
  clientId: string | null;
}
export interface ConversationSummary {
  id: string;
  kind: "direct" | "group";
  /** Group name, or the other person's display name. */
  title: string;
  /** The other person (direct chats). */
  person: PersonCard | null;
  memberCount: number;
  lastMessage: null | {
    kind: "text" | "voice";
    snippet: string | null;
    voiceKind: "natural" | "musical" | null;
    at: string;
    fromMe: boolean;
    deleted: boolean;
  };
  lastActivityAt: string;
  unread: number;
  muted: boolean;
  archived: boolean;
  /** direct: both people have taken part (or it came from an accepted invitation). Calls need this. */
  established: boolean;
  /** I have been invited to this group and haven't answered. */
  invited: boolean;
}
export interface ConversationDetail extends ConversationSummary {
  role: MemberRole;
  members: MemberDto[];
  /** Groups: who invited me, while my invitation is open. */
  invitedBy: PersonCard | null;
  canCall: boolean;
  /** Direct: they have turned read receipts off, or I have. */
  readReceipts: boolean;
}

export type CallStatus = "ringing" | "active" | "ended";
export type CallEndReason =
  | "completed"
  | "declined"
  | "cancelled"
  | "missed"
  | "busy"
  | "failed"
  | "network";
export interface CallDto {
  id: string;
  conversationId: string;
  direction: "outgoing" | "incoming";
  person: PersonCard;
  status: CallStatus;
  endReason: CallEndReason | null;
  createdAt: string;
  answeredAt: string | null;
  endedAt: string | null;
  /** Seconds of conversation (connected → ended). null if it never connected. */
  durationSeconds: number | null;
  /** Convenience for the history list: this one was missed by me. */
  missed: boolean;
}
export interface IceServersDto {
  iceServers: { urls: string[]; username?: string; credential?: string }[];
  /** Seconds the TURN credentials stay valid. */
  ttl: number;
}

/** Server → client events on the realtime socket. */
export type ServerEvent =
  | { type: "ready"; userId: string }
  | { type: "message.new"; message: MessageDto }
  | {
      type: "message.deleted";
      conversationId: string;
      messageId: string;
      seq: number;
      by: "sender" | "admin";
    }
  | { type: "conversation.read"; conversationId: string; byUsername: string; upToSeq: number }
  | { type: "conversation.updated"; conversationId: string }
  | { type: "call.incoming"; call: CallDto }
  | { type: "call.accepted"; callId: string }
  | { type: "call.ended"; callId: string; reason: CallEndReason }
  | { type: "call.signal"; callId: string; data: SignalData }
  | { type: "call.peer"; callId: string; state: "connected" | "reconnecting" | "reconnected" }
  | { type: "notification.new"; unread: number }
  | { type: "pong" }
  | { type: "error"; code: string; message: string };

export type { VoiceIntroDto };
