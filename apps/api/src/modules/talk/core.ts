import type { ConversationSummary, MessageDto, PersonCard } from "@veya/shared";
import { sql } from "drizzle-orm";
import type { Database } from "../../db/client";
import { avatarUrl } from "../../lib/media-urls";

export interface Card extends PersonCard {
  userId: string;
}

/** Display cards for a set of users, one query. Unknown ids are simply absent. */
export async function cardsFor(db: Database, ids: string[]): Promise<Map<string, Card>> {
  const out = new Map<string, Card>();
  if (ids.length === 0) return out;
  const unique = [...new Set(ids)];
  const res = await db.execute<{
    user_id: string;
    handle: string;
    display_name: string;
    avatar_key: string | null;
  }>(
    sql`select user_id, handle, display_name, avatar_key from profiles
        where user_id in (${sql.join(
          unique.map((i) => sql`${i}`),
          sql`, `,
        )})`,
  );
  for (const r of res.rows)
    out.set(r.user_id, {
      userId: r.user_id,
      username: r.handle,
      displayName: r.display_name,
      avatarUrl: avatarUrl(r.handle, r.avatar_key),
    });
  return out;
}

export const directKey = (a: string, b: string): string => (a < b ? `${a}:${b}` : `${b}:${a}`);
export const otherOf = (key: string, me: string): string => {
  const [x, y] = key.split(":") as [string, string];
  return x === me ? y : x;
};

export type MessageRow = {
  id: string;
  seq: number | string;
  conversation_id: string;
  sender_id: string;
  kind: "text" | "voice";
  body: string | null;
  voice_key: string | null;
  voice_seconds: number | null;
  voice_kind: "natural" | "musical" | null;
  client_id: string | null;
  deleted_at: Date | null;
  deleted_by: "sender" | "admin" | null;
  created_at: Date;
};

/** One message as one specific viewer may see it. `read` is decided by the caller (it needs prefs). */
export function messageDto(
  m: MessageRow,
  viewerId: string,
  sender: PersonCard,
  read: boolean | null,
): MessageDto {
  const deleted = m.deleted_at !== null;
  return {
    id: m.id,
    seq: Number(m.seq),
    conversationId: m.conversation_id,
    sender: {
      username: sender.username,
      displayName: sender.displayName,
      avatarUrl: sender.avatarUrl,
    },
    mine: m.sender_id === viewerId,
    kind: m.kind,
    body: deleted ? null : m.body,
    voice:
      !deleted && m.kind === "voice" && m.voice_seconds !== null && m.voice_kind
        ? { url: `/v1/messages/${m.id}/audio`, seconds: m.voice_seconds, kind: m.voice_kind }
        : null,
    createdAt: new Date(m.created_at).toISOString(),
    deleted: deleted ? { by: m.deleted_by ?? "sender" } : null,
    read,
    clientId: m.sender_id === viewerId ? m.client_id : null,
  };
}

export type Summary = ConversationSummary;
