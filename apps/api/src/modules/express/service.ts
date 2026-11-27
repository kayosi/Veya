import { randomBytes, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { rm } from "node:fs/promises";
import {
  type Audience,
  CAPTION_MAX,
  extractMentions,
  type FeedPage,
  LINK_LIKE,
  MAX_POST_VOICE_SECONDS,
  MAX_REPLY_VOICE_SECONDS,
  POST_TEXT_MAX,
  type PostDto,
  type PostKind,
  type PostStatus,
  REPLY_TEXT_MAX,
  type ReactionKind,
  type RepliesPage,
  type ReplyPolicy,
  type VoiceStyle,
} from "@veya/shared";
import { type SQL, sql } from "drizzle-orm";
import type { AppContext } from "../../lib/context";
import { AppError } from "../../lib/errors";
import { MAX_POST_AUDIO_BYTES, processPostImage, processVoiceIntro } from "../../lib/media";
import { avatarUrl } from "../../lib/media-urls";
import { pgArray } from "../../lib/sql";
import { JobQueue, probeVideo, sniffVideoContainer, transcodeVideo } from "../../lib/video";
import { fetchSavedMusicalAudio, fetchSavedStyle } from "../../lib/voice-engine";
import { postingCommunity } from "../community/membership";
import { syncTags } from "../discover/tags";
import { notifierFor } from "../notifications/notifier";
import { assertAllowed } from "../safety/restrictions";
import { cardsFor } from "../talk/core";
import {
  engagementColsSql,
  POST_FROM,
  POST_JOINS,
  replyCountSql,
  reposterVisibleSql,
  visibleSql,
} from "./access";

const REPLIES_PER_THREAD_PER_HOUR = 10;
const NOT_FOUND = () => new AppError("NOT_FOUND", "That post doesn't exist.");
const UUID_RE = /^[0-9a-f-]{36}$/;
const newKey = (dir: string, id: string, ext: string) =>
  `${dir}/${id}/${randomBytes(12).toString("hex")}.${ext}`;

export type PostRow = {
  id: string;
  author_id: string;
  parent_id: string | null;
  kind: PostKind;
  body: string | null;
  audience: Audience | "community" | null;
  status: PostStatus;
  community_id: string | null;
  community_slug: string | null;
  community_name: string | null;
  failure_reason: string | null;
  voice_key: string | null;
  voice_seconds: number | null;
  voice_kind: "natural" | "musical" | null;
  video_key: string | null;
  thumb_key: string | null;
  video_seconds: number | null;
  video_width: number | null;
  video_height: number | null;
  image_key: string | null;
  published_at: Date | null;
  edited_at: Date | null;
  created_at: Date;
  reply_count: number;
  sort_at: string;
  reply_policy: ReplyPolicy;
  challenge: boolean;
  voice_style: VoiceStyle | null;
  reactions: Partial<Record<ReactionKind, number>> | null;
  my_reaction: ReactionKind | null;
  repost_count: number;
  i_reposted: boolean;
  author_follow: "active" | "pending" | null;
  can_reply: boolean;
  reposter_id?: string | null;
};
type Which = "audio" | "video" | "thumb" | "image";

const COLS = (
  viewer: string | null,
  sortExpr: SQL = sql`coalesce(x.published_at, x.created_at)`,
) => sql`
  x.id, x.author_id, x.parent_id, x.kind, x.body, x.audience, x.status, x.failure_reason,
  p.community_id, pc.slug as community_slug, pc.name as community_name,
  x.voice_key, x.voice_seconds, x.voice_kind, x.video_key, x.thumb_key, x.video_seconds,
  x.video_width, x.video_height, x.image_key, x.published_at, x.edited_at, x.created_at,
  x.reply_policy, x.challenge, x.voice_style,
  ${replyCountSql(viewer)} as reply_count,
  ${engagementColsSql(viewer)},
  ${sortExpr}::text as sort_at`;

const ZERO = "00000000-0000-0000-0000-000000000000";
const encodeCursor = (r: { sort_at: string; id: string; reposter_id?: string | null }) =>
  Buffer.from(JSON.stringify({ at: r.sort_at, id: r.id, rp: r.reposter_id ?? ZERO })).toString(
    "base64url",
  );
function decodeCursor(c: string | undefined): { at: string; id: string; rp: string } | null {
  if (!c) return null;
  try {
    const v = JSON.parse(Buffer.from(c, "base64url").toString("utf8")) as {
      at?: unknown;
      id?: unknown;
      rp?: unknown;
    };
    if (
      typeof v.at === "string" &&
      typeof v.id === "string" &&
      UUID_RE.test(v.id) &&
      !Number.isNaN(Date.parse(v.at))
    )
      return {
        at: v.at,
        id: v.id,
        rp: typeof v.rp === "string" && UUID_RE.test(v.rp) ? v.rp : ZERO,
      };
  } catch {
    /* fall through */
  }
  throw new AppError("VALIDATION_ERROR", "That page link is no longer valid.");
}

export interface VoiceMeta {
  audience: Audience;
  caption?: string | null;
  clientId: string;
  replyPolicy?: ReplyPolicy;
  challenge?: boolean;
  /** Let others reuse the musical settings (only meaningful for a musical voice post). */
  shareStyle?: boolean;
  /** Post into this community (slug) instead of a personal audience. */
  community?: string | undefined;
}

export function createExpressService(ctx: AppContext) {
  const { db, storage, log, env } = ctx;
  const queue = new JobQueue(env.VIDEO_CONCURRENCY, env.VIDEO_QUEUE_MAX);

  // ── Reading ──────────────────────────────────────────────────────────────
  async function toDtos(rows: PostRow[], viewer: string | null): Promise<PostDto[]> {
    const cards = await cardsFor(db, [
      ...rows.map((r) => r.author_id),
      ...rows.flatMap((r) => (r.reposter_id ? [r.reposter_id] : [])),
    ]);
    const REACTION_ZERO = { like: 0, love: 0, laugh: 0, moved: 0 };
    return rows.map((r) => {
      const mine = viewer !== null && r.author_id === viewer;
      const c = cards.get(r.author_id);
      const v = (k: string) => k.split("/").pop()?.slice(0, 8) ?? "";
      return {
        id: r.id,
        kind: r.kind,
        author: c
          ? { username: c.username, displayName: c.displayName, avatarUrl: c.avatarUrl }
          : { username: "unknown", displayName: "Unknown", avatarUrl: avatarUrl("unknown", null) },
        mine,
        body: r.body,
        audience: mine && r.audience !== "community" ? r.audience : null,
        community:
          r.community_slug && r.community_name
            ? { slug: r.community_slug, name: r.community_name }
            : null,
        status: r.status,
        failure: mine ? r.failure_reason : null,
        voice:
          r.voice_key && r.voice_seconds !== null && r.voice_kind
            ? {
                url: `/v1/posts/${r.id}/audio?v=${v(r.voice_key)}`,
                seconds: r.voice_seconds,
                kind: r.voice_kind,
              }
            : null,
        video:
          r.video_key && r.thumb_key && r.video_seconds !== null
            ? {
                url: `/v1/posts/${r.id}/video?v=${v(r.video_key)}`,
                thumbUrl: `/v1/posts/${r.id}/thumb?v=${v(r.thumb_key)}`,
                seconds: r.video_seconds,
                width: r.video_width ?? 0,
                height: r.video_height ?? 0,
              }
            : null,
        image: r.image_key ? { url: `/v1/posts/${r.id}/image?v=${v(r.image_key)}` } : null,
        parentId: r.parent_id,
        replyCount: r.reply_count,
        createdAt: new Date(r.created_at).toISOString(),
        publishedAt: r.published_at ? new Date(r.published_at).toISOString() : null,
        editedAt: r.edited_at ? new Date(r.edited_at).toISOString() : null,
        canReply: r.can_reply === true,
        replyPolicy: r.parent_id ? null : r.reply_policy,
        challenge: r.challenge,
        reactions: { ...REACTION_ZERO, ...(r.reactions ?? {}) },
        myReaction: r.my_reaction,
        reposts: r.repost_count,
        iReposted: r.i_reposted,
        repostedBy:
          r.reposter_id && cards.get(r.reposter_id)
            ? {
                username: (cards.get(r.reposter_id) as { username: string }).username,
                displayName: (cards.get(r.reposter_id) as { displayName: string }).displayName,
                avatarUrl: (cards.get(r.reposter_id) as { avatarUrl: string | null }).avatarUrl,
              }
            : null,
        authorFollowing:
          mine || viewer === null
            ? null
            : r.author_follow === "active"
              ? "following"
              : r.author_follow === "pending"
                ? "requested"
                : "none",
        styleShared: r.voice_style !== null,
      };
    });
  }

  async function visibleRows(
    viewer: string | null,
    where: SQL,
    tail: SQL = sql``,
  ): Promise<PostRow[]> {
    const res = await db.execute<PostRow>(
      sql`select ${COLS(viewer)} ${POST_FROM} where ${visibleSql(viewer)} and ${where} ${tail}`,
    );
    return res.rows;
  }

  async function row(viewer: string | null, id: string): Promise<PostRow> {
    if (!UUID_RE.test(id)) throw NOT_FOUND();
    const r = (await visibleRows(viewer, sql`x.id = ${id}`))[0];
    if (!r) throw NOT_FOUND();
    return r;
  }
  async function dto(viewer: string | null, id: string): Promise<PostDto> {
    const r = await row(viewer, id);
    return (await toDtos([r], viewer))[0] as PostDto;
  }
  const get = dto;

  async function feed(
    viewer: string | null,
    q: {
      scope: "latest" | "following" | "user" | "mine" | "active" | "challenges" | "community";
      community?: string;
      kind?: "all" | "voice" | "musical" | "text" | "video";
      tag?: string;
      username?: string;
      cursor?: string;
      limit: number;
    },
  ): Promise<FeedPage> {
    // Every feed is a list of "items": (post, time, who shared it). Most items are the posts themselves;
    // some scopes also include reposts. The visibility rule is then applied once, to the original post.
    let items: SQL;
    let outer: SQL = sql`true`;
    const follows = (who: string) =>
      sql`exists(select 1 from follows f where f.follower_id = ${viewer} and f.followee_id = ${sql.raw(who)} and f.status = 'active')`;
    if (q.scope === "latest" || q.scope === "challenges") {
      items = sql`select x.id as post_id, x.published_at as at, null::uuid as reposter_id from posts x
        where x.parent_id is null and x.status = 'published' and x.audience = 'public'
        ${q.scope === "challenges" ? sql`and x.challenge` : sql``}`;
    } else if (q.scope === "active") {
      // Public threads where at least two people have exchanged three or more replies in the last 3 days,
      // ordered by their latest reply. It is "recently active", not "most engaging".
      items = sql`select r.parent_id as post_id, max(r.published_at) as at, null::uuid as reposter_id
        from posts r where r.parent_id is not null and r.status = 'published' and r.published_at > now() - interval '3 days'
        group by r.parent_id having count(*) >= 3 and count(distinct r.author_id) >= 2`;
      outer = sql`x.audience = 'public' and x.status = 'published'`;
    } else if (q.scope === "following") {
      if (!viewer) throw new AppError("UNAUTHENTICATED", "Please sign in.");
      items = sql`
        select x.id as post_id, x.published_at as at, null::uuid as reposter_id from posts x
          where x.parent_id is null and x.status = 'published' and x.audience in ('public', 'followers')
            and ${follows("x.author_id")}
        union all
        select rp.post_id, rp.created_at, rp.user_id from reposts rp join posts op on op.id = rp.post_id
          where ${follows("rp.user_id")} and not ${follows("op.author_id")}`;
    } else if (q.scope === "community") {
      if (!q.community) throw new AppError("VALIDATION_ERROR", "Say which community.");
      items = sql`select x.id as post_id, x.published_at as at, null::uuid as reposter_id from posts x
        join communities cc on cc.id = x.community_id
        where x.parent_id is null and x.status = 'published' and cc.slug = ${q.community}`;
    } else if (q.scope === "mine") {
      if (!viewer) throw new AppError("UNAUTHENTICATED", "Please sign in.");
      items = sql`select x.id as post_id, coalesce(x.published_at, x.created_at) as at, null::uuid as reposter_id
        from posts x where x.parent_id is null and x.author_id = ${viewer} and x.community_id is null`;
    } else {
      if (!q.username) throw new AppError("VALIDATION_ERROR", "Say whose posts you want.");
      const t = await db.execute<{ user_id: string }>(
        sql`select user_id from profiles where lower(handle) = lower(${q.username})`,
      );
      const target = t.rows[0]?.user_id;
      if (!target) return { posts: [], nextCursor: null };
      items = sql`
        select x.id as post_id, x.published_at as at, null::uuid as reposter_id from posts x
          where x.parent_id is null and x.status = 'published' and x.author_id = ${target}
            and x.community_id is null
        union all
        select rp.post_id, rp.created_at, rp.user_id from reposts rp where rp.user_id = ${target}`;
    }
    if (
      viewer &&
      (["latest", "challenges", "active", "following", "community"] as string[]).includes(q.scope)
    )
      outer = sql`${outer} and not exists(select 1 from user_mutes um where um.user_id = ${viewer} and um.muted_id in (x.author_id, it.reposter_id))`;
    if (q.kind === "voice") outer = sql`${outer} and x.kind = 'voice' and x.voice_kind = 'natural'`;
    else if (q.kind === "musical")
      outer = sql`${outer} and x.kind = 'voice' and x.voice_kind = 'musical'`;
    else if (q.kind === "text" || q.kind === "video") outer = sql`${outer} and x.kind = ${q.kind}`;
    if (q.tag)
      outer = sql`${outer} and exists(select 1 from post_tags pt where pt.post_id = x.id and pt.tag = ${q.tag})`;
    const cur = decodeCursor(q.cursor);
    const after = cur
      ? sql`and (it.at, x.id, coalesce(it.reposter_id, ${ZERO}::uuid)) < (${cur.at}::timestamptz, ${cur.id}::uuid, ${cur.rp}::uuid)`
      : sql``;
    const res = await db.execute<PostRow>(sql`
      with it as (${items})
      select ${COLS(viewer, sql`it.at`)}, it.reposter_id
      from it join posts x on x.id = it.post_id ${POST_JOINS}
      where ${visibleSql(viewer)} and ${reposterVisibleSql(viewer)} and ${outer} and x.parent_id is null ${after}
      order by it.at desc, x.id desc, coalesce(it.reposter_id, ${ZERO}::uuid) desc
      limit ${q.limit + 1}`);
    const rows = res.rows;
    const page = rows.slice(0, q.limit);
    const last = page[page.length - 1];
    return {
      posts: await toDtos(page, viewer),
      nextCursor: rows.length > q.limit && last ? encodeCursor(last) : null,
    };
  }

  /** Posts by id in the given order, keeping only those this viewer may see right now. */
  async function hydrate(viewer: string | null, ids: string[]): Promise<PostDto[]> {
    if (ids.length === 0) return [];
    const rows = await visibleRows(
      viewer,
      sql`x.id = any(${pgArray(ids, "uuid")}) and x.parent_id is null`,
      sql`limit ${ids.length}`,
    );
    const byId = new Map(rows.map((r) => [r.id, r]));
    const ordered = ids.flatMap((i) => (byId.has(i) ? [byId.get(i) as PostRow] : []));
    return toDtos(ordered, viewer);
  }

  async function replies(
    viewer: string | null,
    postId: string,
    q: { cursor?: string; limit: number },
  ): Promise<RepliesPage> {
    const target = await row(viewer, postId);
    const root = target.parent_id ?? target.id;
    const cur = decodeCursor(q.cursor);
    const after = cur
      ? sql`and (x.published_at, x.id) > (${cur.at}::timestamptz, ${cur.id}::uuid)`
      : sql``;
    const rows = await visibleRows(
      viewer,
      sql`x.parent_id = ${root} ${after} ${
        viewer
          ? sql`and not exists(select 1 from user_mutes um where um.user_id = ${viewer} and um.muted_id = x.author_id)`
          : sql``
      }`,
      sql`order by x.published_at asc, x.id asc limit ${q.limit + 1}`,
    );
    const page = rows.slice(0, q.limit);
    const last = page[page.length - 1];
    return {
      replies: await toDtos(page, viewer),
      nextCursor: rows.length > q.limit && last ? encodeCursor(last) : null,
    };
  }

  // ── Writing ──────────────────────────────────────────────────────────────
  async function existingByClient(
    me: string,
    clientId: string,
  ): Promise<{ id: string; status: PostStatus } | null> {
    const r = await db.execute<{ id: string; status: PostStatus }>(
      sql`select id, status from posts where author_id = ${me} and client_id = ${clientId}`,
    );
    return r.rows[0] ?? null;
  }
  async function dropFiles(keys: (string | null)[]): Promise<void> {
    for (const k of keys)
      if (k)
        await storage
          .delete(k)
          .catch((e) => log.warn({ err: e, key: k }, "could not delete media"));
  }
  const cleanCaption = (c: string | null | undefined): string | null => {
    const t = (c ?? "").trim();
    if (t.length > CAPTION_MAX)
      throw new AppError("VALIDATION_ERROR", `Keep the caption under ${CAPTION_MAX} characters.`);
    return t || null;
  };
  const cleanText = (b: string, max: number): string => {
    const t = b.trim();
    if (!t) throw new AppError("VALIDATION_ERROR", "Write something first.");
    if (t.length > max) throw new AppError("VALIDATION_ERROR", `Keep it under ${max} characters.`);
    return t;
  };

  /** A challenge asks the public for voice replies, so it cannot be private. */
  function assertChallenge(audience: Audience | null, challenge: boolean | undefined): void {
    if (challenge && audience === "private")
      throw new AppError(
        "VALIDATION_ERROR",
        "A challenge needs an audience: choose Everyone or Followers.",
      );
  }

  async function createText(
    me: string,
    i: {
      body: string;
      audience: Audience;
      clientId: string;
      draft: boolean;
      replyPolicy?: ReplyPolicy;
      challenge?: boolean;
      community?: string | undefined;
    },
  ): Promise<PostDto> {
    await assertAllowed(db, me, "posting");
    const body = cleanText(i.body, POST_TEXT_MAX);
    const comm = i.community ? await postingCommunity(db, me, i.community) : null;
    if (comm && i.draft)
      throw new AppError("VALIDATION_ERROR", "Community discussions are shared right away.");
    assertChallenge(i.audience, i.challenge);
    const id = randomUUID();
    const retry = await existingByClient(me, i.clientId);
    await db.execute(sql`
      insert into posts (id, author_id, kind, body, audience, community_id, status, client_id, published_at, reply_policy, challenge)
      values (${id}, ${me}, 'text', ${body}, ${comm ? "community" : i.audience}, ${comm?.id ?? null},
              ${i.draft ? "draft" : "published"}, ${i.clientId},
              ${i.draft ? null : sql`now()`}, ${i.replyPolicy ?? "everyone"}, ${i.challenge ?? false})
      on conflict (author_id, client_id) where client_id is not null do nothing`);
    const ex = await existingByClient(me, i.clientId);
    await syncTags(db, ex?.id ?? id, body);
    const out = await dto(me, ex?.id ?? id);
    if (!retry && !i.draft) await afterCreate(me, out);
    return out;
  }

  async function own(me: string, id: string): Promise<PostRow & { client_id: string | null }> {
    if (!UUID_RE.test(id)) throw NOT_FOUND();
    const r = await db.execute<PostRow & { client_id: string | null }>(
      sql`select x.*, 0 as reply_count, '' as sort_at from posts x where x.id = ${id} and x.author_id = ${me}`,
    );
    if (!r.rows[0]) throw NOT_FOUND();
    return r.rows[0];
  }

  async function update(
    me: string,
    id: string,
    patch: { body?: string; audience?: Audience; replyPolicy?: ReplyPolicy },
  ): Promise<PostDto> {
    const p = await own(me, id);
    if (p.status === "processing")
      throw new AppError("CONFLICT", "That post is still being processed.");
    if (patch.audience !== undefined && p.audience === "community")
      throw new AppError(
        "VALIDATION_ERROR",
        "A community discussion stays in its community. Delete it to share it elsewhere.",
      );
    if (patch.replyPolicy !== undefined && p.parent_id)
      throw new AppError("VALIDATION_ERROR", "Only the original post can limit who replies.");
    if (patch.audience !== undefined && p.parent_id)
      throw new AppError(
        "VALIDATION_ERROR",
        "A reply is visible to whoever can see the post it answers.",
      );
    let body: string | null | undefined;
    if (patch.body !== undefined)
      body =
        p.kind === "text"
          ? cleanText(patch.body, p.parent_id ? REPLY_TEXT_MAX : POST_TEXT_MAX)
          : cleanCaption(patch.body);
    const bodyChanged = body !== undefined && body !== p.body;
    await db.execute(sql`
      update posts set
        body = ${body === undefined ? sql`body` : sql`${body}`},
        audience = ${patch.audience === undefined ? sql`audience` : sql`${patch.audience}`},
        reply_policy = ${patch.replyPolicy === undefined ? sql`reply_policy` : sql`${patch.replyPolicy}`},
        edited_at = ${bodyChanged && p.status === "published" ? sql`now()` : sql`edited_at`},
        updated_at = now()
      where id = ${id} and author_id = ${me}`);
    if (bodyChanged && !p.parent_id) await syncTags(db, id, body);
    return dto(me, id);
  }

  async function publish(me: string, id: string): Promise<PostDto> {
    await assertAllowed(db, me, "posting");
    const p = await own(me, id);
    if (p.status === "published") return dto(me, id);
    if (p.status !== "draft") throw new AppError("CONFLICT", "Only drafts can be published.");
    await db.execute(
      sql`update posts set status = 'published', published_at = now(), updated_at = now() where id = ${id} and status = 'draft'`,
    );
    const out = await dto(me, id);
    await afterCreate(me, out);
    return out;
  }

  async function setImage(me: string, id: string, input: Buffer): Promise<PostDto> {
    const p = await own(me, id);
    if (p.kind !== "text" || p.parent_id)
      throw new AppError("VALIDATION_ERROR", "Photos can be added to your own text posts.");
    const img = await processPostImage(input);
    const key = newKey("posts", id, "webp");
    await storage.put(key, img.data);
    await db.execute(sql`update posts set image_key = ${key}, updated_at = now() where id = ${id}`);
    await dropFiles([p.image_key]);
    return dto(me, id);
  }
  async function removeImage(me: string, id: string): Promise<PostDto> {
    const p = await own(me, id);
    await db.execute(sql`update posts set image_key = null, updated_at = now() where id = ${id}`);
    await dropFiles([p.image_key]);
    return dto(me, id);
  }

  /** Voice post or reply. `parent` is the ROOT post id for a reply. */
  async function insertVoice(
    me: string,
    x: {
      parent: string | null;
      audience: Audience | "community" | null;
      communityId?: string | null | undefined;
      caption: string | null;
      clientId: string;
      replyPolicy?: ReplyPolicy | undefined;
      challenge?: boolean | undefined;
      style?: VoiceStyle | null | undefined;
    },
    audio: { data: Buffer; seconds: number; kind: "natural" | "musical" },
  ): Promise<PostDto> {
    const dup = await existingByClient(me, x.clientId);
    if (dup) return dto(me, dup.id);
    const id = randomUUID();
    const key = newKey("posts", id, "mp3");
    await storage.put(key, audio.data);
    const ins = await db.execute<{ id: string }>(sql`
      insert into posts (id, author_id, parent_id, kind, body, audience, community_id, status, voice_key, voice_seconds, voice_kind, client_id, published_at,
                         reply_policy, challenge, voice_style)
      values (${id}, ${me}, ${x.parent}, 'voice', ${x.caption}, ${x.audience}, ${x.communityId ?? null}, 'published', ${key}, ${audio.seconds}, ${audio.kind}, ${x.clientId}, now(),
              ${x.replyPolicy ?? "everyone"}, ${x.challenge ?? false}, ${x.style ? JSON.stringify(x.style) : null}::jsonb)
      on conflict (author_id, client_id) where client_id is not null do nothing
      returning id`);
    if (!ins.rows[0]) {
      await dropFiles([key]); // a concurrent retry won
      const ex = await existingByClient(me, x.clientId);
      return dto(me, ex?.id ?? id);
    }
    if (!x.parent) await syncTags(db, id, x.caption);
    const out = await dto(me, id);
    await afterCreate(me, out);
    return out;
  }

  async function voiceUpload(me: string, buf: Buffer, m: VoiceMeta): Promise<PostDto> {
    await assertAllowed(db, me, "posting");
    const dup = await existingByClient(me, m.clientId);
    if (dup) return dto(me, dup.id);
    const caption = cleanCaption(m.caption);
    const comm = m.community ? await postingCommunity(db, me, m.community) : null;
    assertChallenge(m.audience, m.challenge);
    const a = await processVoiceIntro(buf, MAX_POST_VOICE_SECONDS, MAX_POST_AUDIO_BYTES);
    // An upload is only ever labelled natural: "musical" comes exclusively from the voice engine.
    return insertVoice(
      me,
      {
        parent: null,
        audience: comm ? "community" : m.audience,
        communityId: comm?.id ?? null,
        caption,
        clientId: m.clientId,
        replyPolicy: m.replyPolicy,
        challenge: m.challenge,
      },
      { ...a, kind: "natural" },
    );
  }
  async function voiceImport(me: string, savedId: string, m: VoiceMeta): Promise<PostDto> {
    await assertAllowed(db, me, "posting");
    const dup = await existingByClient(me, m.clientId);
    if (dup) return dto(me, dup.id);
    const caption = cleanCaption(m.caption);
    const comm = m.community ? await postingCommunity(db, me, m.community) : null;
    assertChallenge(m.audience, m.challenge);
    const style = m.shareStyle ? await fetchSavedStyle(env, me, savedId) : null;
    const raw = await fetchSavedMusicalAudio(env, me, savedId);
    const a = await processVoiceIntro(raw, MAX_POST_VOICE_SECONDS, MAX_POST_AUDIO_BYTES);
    return insertVoice(
      me,
      {
        parent: null,
        audience: comm ? "community" : m.audience,
        communityId: comm?.id ?? null,
        caption,
        clientId: m.clientId,
        replyPolicy: m.replyPolicy,
        challenge: m.challenge,
        style,
      },
      { ...a, kind: "musical" },
    );
  }

  // ── Notifications raised by a new post or reply ─────────────────────────
  const notifier = notifierFor(ctx);
  /**
   * Tells the right people, once: whoever was @mentioned (only if they can see the post), the author of the
   * thread that was replied to, and members who asked to hear about new discussions in a community.
   * Never throws: notification trouble must not undo a post.
   */
  async function afterCreate(me: string, post: PostDto): Promise<void> {
    try {
      const told = new Set<string>([me]);
      for (const handle of extractMentions(post.body)) {
        const u = await db.execute<{ user_id: string }>(
          sql`select user_id from profiles where lower(handle) = ${handle}`,
        );
        const uid = u.rows[0]?.user_id;
        if (!uid || told.has(uid)) continue;
        // A mention must never be a way to learn about a post you can't see.
        const seen = await visibleRows(uid, sql`x.id = ${post.id}`, sql`limit 1`);
        if (seen.length === 0) continue;
        if (
          await notifier.notify({
            userId: uid,
            kind: "mention",
            actorId: me,
            postId: post.parentId ?? post.id,
            communityId: await communityOf(post.parentId ?? post.id),
            data: { replyId: post.parentId ? post.id : null },
          })
        )
          told.add(uid);
      }
      if (post.parentId) {
        const root = await db.execute<{ author_id: string; community_id: string | null }>(
          sql`select author_id, community_id from posts where id = ${post.parentId}`,
        );
        const owner = root.rows[0]?.author_id;
        if (owner && !told.has(owner))
          await notifier.notify({
            userId: owner,
            kind: post.kind === "voice" ? "voice_reply" : "reply",
            actorId: me,
            postId: post.parentId,
            communityId: root.rows[0]?.community_id ?? null,
            dedupeKey: `${post.kind === "voice" ? "voice_reply" : "reply"}:${post.parentId}`,
            data: { replyId: post.id },
          });
      } else if (post.community) {
        const cid = await communityOf(post.id);
        const subs = await db.execute<{ user_id: string }>(sql`
          select user_id from community_members
          where community_id = ${cid} and status = 'active' and notify_discussions and user_id <> ${me}
          limit 200`);
        for (const s of subs.rows)
          if (!told.has(s.user_id))
            await notifier.notify({
              userId: s.user_id,
              kind: "community_discussion",
              actorId: me,
              communityId: cid,
              postId: post.id,
              dedupeKey: `disc:${cid}`,
            });
      }
    } catch (e) {
      log.warn({ err: String(e) }, "post notifications failed");
    }
  }
  async function communityOf(postId: string): Promise<string | null> {
    const r = await db.execute<{ community_id: string | null }>(
      sql`select community_id from posts where id = ${postId}`,
    );
    return r.rows[0]?.community_id ?? null;
  }

  // ── Replies ──────────────────────────────────────────────────────────────
  async function replyTarget(me: string, postId: string): Promise<string> {
    const t = await row(me, postId); // visibility incl. blocks: a blocked person can't reply
    if (t.status !== "published") throw NOT_FOUND();
    if (!t.can_reply)
      throw new AppError("FORBIDDEN", "The author has limited who can reply to this.");
    return t.parent_id ?? t.id;
  }
  /** Spam guards for public replies: no repeated text, and a ceiling per person per thread. */
  async function guardReply(me: string, root: string, body: string | null): Promise<void> {
    const r = await db.execute<{ n: number; dup: boolean }>(sql`
      select count(*)::int as n,
             coalesce(bool_or(${body}::text is not null and body is not null and lower(body) = lower(${body}::text)
                              and published_at > now() - interval '10 minutes'), false) as dup
      from posts where parent_id = ${root} and author_id = ${me} and published_at > now() - interval '1 hour'`);
    if (r.rows[0]?.dup) throw new AppError("CONFLICT", "You already said that here a moment ago.");
    if ((r.rows[0]?.n ?? 0) >= REPLIES_PER_THREAD_PER_HOUR)
      throw new AppError(
        "RATE_LIMITED",
        "That's a lot of replies in one conversation. Give it a little while.",
      );
  }
  async function replyText(
    me: string,
    postId: string,
    i: { body: string; clientId: string },
  ): Promise<PostDto> {
    await assertAllowed(db, me, "posting");
    const root = await replyTarget(me, postId);
    const body = cleanText(i.body, REPLY_TEXT_MAX);
    if (LINK_LIKE.test(body))
      throw new AppError("VALIDATION_ERROR", "Links aren't allowed in replies.");
    const retry = await existingByClient(me, i.clientId);
    if (retry) return dto(me, retry.id);
    await guardReply(me, root, body);
    const id = randomUUID();
    await db.execute(sql`
      insert into posts (id, author_id, parent_id, kind, body, status, client_id, published_at)
      values (${id}, ${me}, ${root}, 'text', ${body}, 'published', ${i.clientId}, now())
      on conflict (author_id, client_id) where client_id is not null do nothing`);
    const ex = await existingByClient(me, i.clientId);
    const out = await dto(me, ex?.id ?? id);
    await afterCreate(me, out);
    return out;
  }
  async function replyVoiceUpload(
    me: string,
    postId: string,
    buf: Buffer,
    clientId: string,
  ): Promise<PostDto> {
    await assertAllowed(db, me, "posting");
    const root = await replyTarget(me, postId);
    const dup = await existingByClient(me, clientId);
    if (dup) return dto(me, dup.id);
    await guardReply(me, root, null);
    const a = await processVoiceIntro(buf, MAX_REPLY_VOICE_SECONDS, MAX_POST_AUDIO_BYTES);
    return insertVoice(
      me,
      { parent: root, audience: null, caption: null, clientId },
      { ...a, kind: "natural" },
    );
  }
  async function replyVoiceImport(
    me: string,
    postId: string,
    savedId: string,
    clientId: string,
  ): Promise<PostDto> {
    await assertAllowed(db, me, "posting");
    const root = await replyTarget(me, postId);
    const dup = await existingByClient(me, clientId);
    if (dup) return dto(me, dup.id);
    await guardReply(me, root, null);
    const raw = await fetchSavedMusicalAudio(env, me, savedId);
    const a = await processVoiceIntro(raw, MAX_REPLY_VOICE_SECONDS, MAX_POST_AUDIO_BYTES);
    return insertVoice(
      me,
      { parent: root, audience: null, caption: null, clientId },
      { ...a, kind: "musical" },
    );
  }

  // ── Video ────────────────────────────────────────────────────────────────
  /**
   * `dir` holds the uploaded file at `path`; this function owns it from here and always removes it.
   * The post is created as `processing`; a background job transcodes it and publishes (or marks it failed).
   */
  async function createVideo(
    me: string,
    f: { dir: string; path: string },
    m: VoiceMeta,
  ): Promise<PostDto> {
    await assertAllowed(db, me, "posting");
    const cleanup = () => rm(f.dir, { recursive: true, force: true });
    try {
      const dup = await existingByClient(me, m.clientId);
      if (dup && dup.status !== "failed") {
        await cleanup();
        return dto(me, dup.id);
      }
      if (m.community)
        throw new AppError("VALIDATION_ERROR", "Video isn't available in communities yet.");
      const caption = cleanCaption(m.caption);
      const head = Buffer.alloc(16);
      const fh = createReadStream(f.path, { start: 0, end: 15 });
      let n = 0;
      for await (const c of fh) {
        (c as Buffer).copy(head, n);
        n += (c as Buffer).length;
      }
      const container = sniffVideoContainer(head.subarray(0, n));
      if (!container) throw new AppError("VALIDATION_ERROR", "Use an MP4, MOV or WebM video.");
      await probeVideo(f.path, container);

      if (dup) {
        // A failed attempt is replaced by the retry carrying the same clientId.
        const old = await db.execute<{ video_key: string | null; thumb_key: string | null }>(
          sql`delete from posts where id = ${dup.id} and author_id = ${me} and status = 'failed' returning video_key, thumb_key`,
        );
        await dropFiles([old.rows[0]?.video_key ?? null, old.rows[0]?.thumb_key ?? null]);
      }
      const id = randomUUID();
      const ins = await db.execute<{ id: string }>(sql`
        insert into posts (id, author_id, kind, body, audience, status, client_id)
        values (${id}, ${me}, 'video', ${caption}, ${m.audience}, 'processing', ${m.clientId})
        on conflict (author_id, client_id) where client_id is not null do nothing returning id`);
      if (!ins.rows[0]) {
        await cleanup();
        const ex = await existingByClient(me, m.clientId);
        return dto(me, ex?.id ?? id);
      }
      await syncTags(db, id, caption);
      const accepted = queue.tryEnqueue(() => processVideo(id, f, container));
      if (!accepted) {
        await db.execute(sql`delete from posts where id = ${id}`);
        await cleanup();
        throw new AppError(
          "SERVICE_UNAVAILABLE",
          "We're processing a lot of videos right now. Try again in a minute.",
        );
      }
      return dto(me, id);
    } catch (err) {
      await cleanup();
      throw err;
    }
  }

  async function processVideo(
    id: string,
    f: { dir: string; path: string },
    container: "mp4" | "webm",
  ) {
    const written: string[] = [];
    try {
      const out = await transcodeVideo(f.path, container, `${f.dir}/work`);
      const vKey = newKey("posts", id, "mp4");
      const tKey = newKey("posts", id, "webp");
      await storage.put(vKey, out.video);
      written.push(vKey);
      await storage.put(tKey, out.thumb);
      written.push(tKey);
      const upd = await db.execute<{ id: string }>(sql`
        update posts set status = 'published', video_key = ${vKey}, thumb_key = ${tKey}, video_seconds = ${out.seconds},
               video_width = ${out.width}, video_height = ${out.height}, published_at = now(), failure_reason = null, updated_at = now()
        where id = ${id} and status = 'processing' returning id`);
      if (!upd.rows[0]) await dropFiles(written); // deleted while processing
    } catch (err) {
      await dropFiles(written);
      const reason = err instanceof AppError ? err.message : "Processing failed. Please try again.";
      if (!(err instanceof AppError)) log.error({ err, postId: id }, "video processing failed");
      await db
        .execute(
          sql`update posts set status = 'failed', failure_reason = ${reason}, updated_at = now() where id = ${id} and status = 'processing'`,
        )
        .catch((e) => log.error({ err: e }, "could not mark video failed"));
    } finally {
      await rm(f.dir, { recursive: true, force: true });
    }
  }

  /** On boot: videos that were being processed when the server stopped cannot resume. */
  async function recover(): Promise<number> {
    const r = await db.execute(
      sql`update posts set status = 'failed', failure_reason = 'Processing was interrupted. Please upload it again.', updated_at = now()
          where status = 'processing'`,
    );
    return r.rowCount ?? 0;
  }

  // ── Deleting ─────────────────────────────────────────────────────────────
  async function remove(me: string, id: string): Promise<void> {
    if (!UUID_RE.test(id)) throw NOT_FOUND();
    const t = await db.execute<{
      id: string;
      author_id: string;
      parent_id: string | null;
      root_author: string;
    }>(
      sql`select x.id, x.author_id, x.parent_id, p.author_id as root_author
          from posts x join posts p on p.id = coalesce(x.parent_id, x.id) where x.id = ${id}`,
    );
    const r = t.rows[0];
    // The author may delete their own post; the owner of a post may delete replies written under it.
    if (!r || (r.author_id !== me && !(r.parent_id && r.root_author === me))) throw NOT_FOUND();
    const gone = await db.execute<{ keys: (string | null)[] }>(sql`
      with doomed as (delete from posts where id = ${id} or parent_id = ${id}
        returning voice_key, video_key, thumb_key, image_key)
      select array_agg(k) as keys from doomed, lateral unnest(array[voice_key, video_key, thumb_key, image_key]) k`);
    await dropFiles(gone.rows[0]?.keys ?? []);
  }

  /** Removes a post (and the replies under it) on a moderator's authority. The caller has checked the role. */
  async function adminRemove(id: string): Promise<void> {
    const gone = await db.execute<{ keys: (string | null)[] }>(sql`
      with doomed as (delete from posts where id = ${id} or parent_id = ${id}
        returning voice_key, video_key, thumb_key, image_key)
      select array_agg(k) as keys from doomed, lateral unnest(array[voice_key, video_key, thumb_key, image_key]) k`);
    await dropFiles(gone.rows[0]?.keys ?? []);
  }

  // ── Media ────────────────────────────────────────────────────────────────
  async function media(viewer: string | null, id: string, which: Which) {
    const r = await row(viewer, id);
    const key = { audio: r.voice_key, video: r.video_key, thumb: r.thumb_key, image: r.image_key }[
      which
    ];
    if (!key) throw NOT_FOUND();
    const data = await storage.get(key);
    if (!data) throw NOT_FOUND();
    const rootPublic = await db.execute<{ pub: boolean }>(
      sql`select (p.audience = 'public' and p.status = 'published') as pub from posts p where p.id = ${r.parent_id ?? r.id}`,
    );
    return {
      data,
      contentType:
        which === "audio" ? "audio/mpeg" : which === "video" ? "video/mp4" : "image/webp",
      // Public published media may be cached briefly by the viewer's browser; everything else never.
      cache:
        rootPublic.rows[0]?.pub && r.status === "published"
          ? "private, max-age=300"
          : "private, no-store",
    };
  }

  /** What a report keeps about a post. */
  async function forReport(me: string, id: string) {
    const r = await row(me, id);
    if (r.author_id === me)
      throw new AppError("VALIDATION_ERROR", "You can't report your own post.");
    if (r.status !== "published") throw NOT_FOUND();
    return {
      row: r,
      snapshot: {
        kind: r.kind,
        body: r.body,
        reply: r.parent_id !== null,
        voiceKind: r.voice_kind,
        voiceSeconds: r.voice_seconds,
        videoSeconds: r.video_seconds,
        hasImage: r.image_key !== null,
        publishedAt: r.published_at ? new Date(r.published_at).toISOString() : null,
      },
      copyKey: r.video_key ?? r.voice_key ?? r.image_key,
    };
  }

  return {
    feed,
    hydrate,
    get,
    replies,
    createText,
    update,
    publish,
    setImage,
    removeImage,
    voiceUpload,
    voiceImport,
    replyText,
    replyVoiceUpload,
    replyVoiceImport,
    createVideo,
    recover,
    remove,
    adminRemove,
    media,
    forReport,
    visibleRow: row,
    idle: () => queue.idle(),
  };
}
export type ExpressService = ReturnType<typeof createExpressService>;

const services = new WeakMap<AppContext, ExpressService>();
/** One service (and one video queue) per application context. */
export function expressFor(ctx: AppContext): ExpressService {
  let s = services.get(ctx);
  if (!s) {
    s = createExpressService(ctx);
    services.set(ctx, s);
  }
  return s;
}
