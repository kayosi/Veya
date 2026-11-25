import type { NotificationDto, NotificationKind, NotificationsPage } from "@veya/shared";
import { sql } from "drizzle-orm";
import type { AppContext } from "../../lib/context";
import { AppError } from "../../lib/errors";
import { cardsFor } from "../talk/core";
import { notifierFor } from "./notifier";

const UUID_RE = /^[0-9a-f-]{36}$/;
type Row = {
  id: string;
  kind: NotificationKind;
  actor_id: string | null;
  post_id: string | null;
  conversation_id: string | null;
  community_id: string | null;
  slug: string | null;
  cname: string | null;
  count: number;
  data: Record<string, string | number | boolean | null>;
  read_at: string | null;
  at: string;
};

function decode(c: string | undefined): { at: string; id: string } | null {
  if (!c) return null;
  try {
    const v = JSON.parse(Buffer.from(c, "base64url").toString("utf8"));
    if (typeof v.at === "string" && !Number.isNaN(Date.parse(v.at)) && UUID_RE.test(v.id)) return v;
  } catch {
    /* fall through */
  }
  throw new AppError("VALIDATION_ERROR", "That page link is no longer valid.");
}

const person = (
  c: { username: string; displayName: string; avatarUrl: string | null } | undefined,
) => (c ? { username: c.username, displayName: c.displayName, avatarUrl: c.avatarUrl } : null);

/** The notification center. Every query is scoped to the signed-in person: there is no way to name someone else's. */
export function createNotificationService(ctx: AppContext) {
  const { db, hub } = ctx;
  const notifier = notifierFor(ctx);

  async function list(
    me: string,
    q: { unread?: boolean | undefined; cursor?: string | undefined; limit: number },
  ): Promise<NotificationsPage> {
    const cur = decode(q.cursor);
    const res = await db.execute<Row>(sql`
      select n.id, n.kind, n.actor_id, n.post_id, n.conversation_id, n.community_id, c.slug, c.name as cname,
             n.count, n.data, n.read_at, n.at::text as at
      from notifications n
        left join communities c on c.id = n.community_id
      where n.user_id = ${me}
        ${q.unread ? sql`and n.read_at is null` : sql``}
        and (n.post_id is null or exists(select 1 from posts p where p.id = n.post_id))
        ${cur ? sql`and (n.at, n.id) < (${cur.at}::timestamptz, ${cur.id}::uuid)` : sql``}
      order by n.at desc, n.id desc
      limit ${q.limit + 1}`);
    const rows = res.rows;
    const page = rows.slice(0, q.limit);
    const cards = await cardsFor(
      db,
      page.flatMap((r) => (r.actor_id ? [r.actor_id] : [])),
    );
    const items: NotificationDto[] = page.map((r) => ({
      id: r.id,
      kind: r.kind,
      actor: person(r.actor_id ? cards.get(r.actor_id) : undefined),
      count: r.count,
      postId: r.post_id,
      conversationId: r.conversation_id,
      community: r.slug && r.cname ? { slug: r.slug, name: r.cname } : null,
      data: r.data ?? {},
      read: r.read_at !== null,
      at: new Date(r.at).toISOString(),
    }));
    const last = rows.length > q.limit ? page[page.length - 1] : undefined;
    return {
      items,
      nextCursor: last
        ? Buffer.from(JSON.stringify({ at: last.at, id: last.id })).toString("base64url")
        : null,
      unread: await notifier.unread(me),
    };
  }

  /** Marks one of MY notifications read. Someone else's id is indistinguishable from a missing one. */
  async function markRead(me: string, id: string): Promise<number> {
    if (!UUID_RE.test(id)) throw new AppError("NOT_FOUND", "That notification doesn't exist.");
    const r = await db.execute(
      sql`update notifications set read_at = coalesce(read_at, now()) where id = ${id} and user_id = ${me}`,
    );
    if ((r.rowCount ?? 0) === 0)
      throw new AppError("NOT_FOUND", "That notification doesn't exist.");
    const n = await notifier.unread(me);
    hub.send(me, { type: "notification.new", unread: n });
    return n;
  }
  async function markAllRead(me: string): Promise<number> {
    await db.execute(
      sql`update notifications set read_at = now() where user_id = ${me} and read_at is null`,
    );
    hub.send(me, { type: "notification.new", unread: 0 });
    return 0;
  }

  return { list, markRead, markAllRead, unread: notifier.unread };
}
export type NotificationService = ReturnType<typeof createNotificationService>;
