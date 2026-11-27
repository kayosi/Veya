import { z } from "zod";
import type { PersonCard } from "./identity";

/** NOTIFICATIONS: what happened that concerns me, collapsed so one busy post is one line. */

export const NOTIFICATION_KINDS = [
  "follow",
  "follow_request",
  "reaction",
  "reply",
  "voice_reply",
  "mention",
  "message",
  "invitation",
  "invitation_accepted",
  "group_invite",
  "community_invite",
  "community_request",
  "community_approved",
  "community_role",
  "community_removed",
  "community_discussion",
  "reminder",
  "moderation",
  "report_update",
] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

export const notificationListQuerySchema = z.object({
  unread: z
    .enum(["true", "false"])
    .transform((v) => v === "true")
    .optional(),
  cursor: z.string().max(256).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

export const pushSubscribeSchema = z
  .object({ endpoint: z.string().url().max(1000) })
  // The browser's JSON also carries encryption keys. VEYA sends payload-free pushes, so it neither needs
  // nor stores them; they are accepted and dropped.
  .passthrough();
export const pushUnsubscribeSchema = z.object({ endpoint: z.string().url().max(1000) }).strict();

export interface NotificationDto {
  id: string;
  kind: NotificationKind;
  actor: PersonCard | null;
  /** How many events this line stands for (e.g. 5 people reacted). */
  count: number;
  postId: string | null;
  conversationId: string | null;
  community: { slug: string; name: string } | null;
  /** Small, kind-specific facts (reaction kind, invitation id, reminder text…). Never message content. */
  data: Record<string, string | number | boolean | null>;
  read: boolean;
  at: string;
}
export interface NotificationsPage {
  items: NotificationDto[];
  nextCursor: string | null;
  unread: number;
}
export interface PushConfigDto {
  /** False until the operator configures VAPID keys. Nothing is pretended: no key, no push. */
  enabled: boolean;
  publicKey: string | null;
}

/** @mentions in post text: a handle, not part of a longer word or an email address. */
export const MENTION_RE = /(?<![\p{L}\p{N}_@.])@([a-z][a-z0-9_]{2,29})(?![\p{L}\p{N}_@])/giu;
export const MAX_MENTIONS_PER_POST = 5;
export function extractMentions(text: string | null | undefined): string[] {
  if (!text) return [];
  const out = new Set<string>();
  for (const m of text.matchAll(MENTION_RE)) {
    out.add((m[1] as string).toLowerCase());
    if (out.size >= MAX_MENTIONS_PER_POST) break;
  }
  return [...out];
}
