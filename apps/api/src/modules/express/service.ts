import { randomBytes, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { rm } from "node:fs/promises";
import {
  type Audience,
  CAPTION_MAX,
  type FeedPage,
  MAX_POST_VOICE_SECONDS,
  MAX_REPLY_VOICE_SECONDS,
  POST_TEXT_MAX,
  type PostDto,
  type PostKind,
  type PostStatus,
  REPLY_TEXT_MAX,
  type RepliesPage,
} from "@veya/shared";
import { type SQL, sql } from "drizzle-orm";
import type { AppContext } from "../../lib/context";
import { AppError } from "../../lib/errors";
import { MAX_POST_AUDIO_BYTES, processPostImage, processVoiceIntro } from "../../lib/media";
import { avatarUrl } from "../../lib/media-urls";
import { JobQueue, probeVideo, sniffVideoContainer, transcodeVideo } from "../../lib/video";
import { fetchSavedMusicalAudio } from "../../lib/voice-engine";
import { cardsFor } from "../talk/core";
import { POST_FROM, replyCountSql, visibleSql } from "./access";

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
  audience: Audience | null;
  status: PostStatus;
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
};
type Which = "audio" | "video" | "thumb" | "image";

const COLS = (viewer: string | null) => sql`
  x.id, x.author_id, x.parent_id, x.kind, x.body, x.audience, x.status, x.failure_reason,
  x.voice_key, x.voice_seconds, x.voice_kind, x.video_key, x.thumb_key, x.video_seconds,
  x.video_width, x.video_height, x.image_key, x.published_at, x.edited_at, x.created_at,
  ${replyCountSql(viewer)} as reply_count,
  coalesce(x.published_at, x.created_at)::text as sort_at`;

const encodeCursor = (r: { sort_at: string; id: string }) =>
  Buffer.from(JSON.stringify({ at: r.sort_at, id: r.id })).toString("base64url");
function decodeCursor(c: string | undefined): { at: string; id: string } | null {
  if (!c) return null;
  try {
    const v = JSON.parse(Buffer.from(c, "base64url").toString("utf8")) as {
      at?: unknown;
      id?: unknown;
    };
    if (
      typeof v.at === "string" &&
      typeof v.id === "string" &&
      UUID_RE.test(v.id) &&
      !Number.isNaN(Date.parse(v.at))
    )
      return { at: v.at, id: v.id };
  } catch {
    /* fall through */
  }
  throw new AppError("VALIDATION_ERROR", "That page link is no longer valid.");
}

export interface VoiceMeta {
  audience: Audience;
  caption?: string | null;
  clientId: string;
}

export function createExpressService(ctx: AppContext) {
  const { db, storage, log, env } = ctx;
  const queue = new JobQueue(env.VIDEO_CONCURRENCY, env.VIDEO_QUEUE_MAX);

  // ── Reading ──────────────────────────────────────────────────────────────
  async function toDtos(rows: PostRow[], viewer: string | null): Promise<PostDto[]> {
    const cards = await cardsFor(
      db,
      rows.map((r) => r.author_id),
    );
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
        audience: mine ? r.audience : null,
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
        canReply: viewer !== null && r.status === "published",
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
      scope: "latest" | "following" | "user" | "mine";
      username?: string;
      cursor?: string;
      limit: number;
    },
  ): Promise<FeedPage> {
    let where: SQL;
    if (q.scope === "latest") {
      where = sql`x.parent_id is null and x.status = 'published' and x.audience = 'public'`;
    } else if (q.scope === "following") {
      if (!viewer) throw new AppError("UNAUTHENTICATED", "Please sign in.");
      where = sql`x.parent_id is null and x.status = 'published' and x.audience in ('public', 'followers')
        and exists(select 1 from follows f where f.follower_id = ${viewer} and f.followee_id = x.author_id and f.status = 'active')`;
    } else if (q.scope === "mine") {
      if (!viewer) throw new AppError("UNAUTHENTICATED", "Please sign in.");
      where = sql`x.parent_id is null and x.author_id = ${viewer}`;
    } else {
      if (!q.username) throw new AppError("VALIDATION_ERROR", "Say whose posts you want.");
      const t = await db.execute<{ user_id: string }>(
        sql`select user_id from profiles where lower(handle) = lower(${q.username})`,
      );
      const target = t.rows[0]?.user_id;
      if (!target) return { posts: [], nextCursor: null };
      where = sql`x.parent_id is null and x.status = 'published' and x.author_id = ${target}`;
    }
    const cur = decodeCursor(q.cursor);
    const after = cur
      ? sql`and (coalesce(x.published_at, x.created_at), x.id) < (${cur.at}::timestamptz, ${cur.id}::uuid)`
      : sql``;
    const rows = await visibleRows(
      viewer,
      sql`${where} ${after}`,
      sql`order by coalesce(x.published_at, x.created_at) desc, x.id desc limit ${q.limit + 1}`,
    );
    const page = rows.slice(0, q.limit);
    const last = page[page.length - 1];
    return {
      posts: await toDtos(page, viewer),
      nextCursor: rows.length > q.limit && last ? encodeCursor(last) : null,
    };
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
      sql`x.parent_id = ${root} ${after}`,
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

  async function createText(
    me: string,
    i: { body: string; audience: Audience; clientId: string; draft: boolean },
  ): Promise<PostDto> {
    const body = cleanText(i.body, POST_TEXT_MAX);
    const id = randomUUID();
    await db.execute(sql`
      insert into posts (id, author_id, kind, body, audience, status, client_id, published_at)
      values (${id}, ${me}, 'text', ${body}, ${i.audience}, ${i.draft ? "draft" : "published"}, ${i.clientId},
              ${i.draft ? null : sql`now()`})
      on conflict (author_id, client_id) where client_id is not null do nothing`);
    const ex = await existingByClient(me, i.clientId);
    return dto(me, ex?.id ?? id);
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
    patch: { body?: string; audience?: Audience },
  ): Promise<PostDto> {
    const p = await own(me, id);
    if (p.status === "processing")
      throw new AppError("CONFLICT", "That post is still being processed.");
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
        edited_at = ${bodyChanged && p.status === "published" ? sql`now()` : sql`edited_at`},
        updated_at = now()
      where id = ${id} and author_id = ${me}`);
    return dto(me, id);
  }

  async function publish(me: string, id: string): Promise<PostDto> {
    const p = await own(me, id);
    if (p.status === "published") return dto(me, id);
    if (p.status !== "draft") throw new AppError("CONFLICT", "Only drafts can be published.");
    await db.execute(
      sql`update posts set status = 'published', published_at = now(), updated_at = now() where id = ${id} and status = 'draft'`,
    );
    return dto(me, id);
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
      audience: Audience | null;
      caption: string | null;
      clientId: string;
    },
    audio: { data: Buffer; seconds: number; kind: "natural" | "musical" },
  ): Promise<PostDto> {
    const dup = await existingByClient(me, x.clientId);
    if (dup) return dto(me, dup.id);
    const id = randomUUID();
    const key = newKey("posts", id, "mp3");
    await storage.put(key, audio.data);
    const ins = await db.execute<{ id: string }>(sql`
      insert into posts (id, author_id, parent_id, kind, body, audience, status, voice_key, voice_seconds, voice_kind, client_id, published_at)
      values (${id}, ${me}, ${x.parent}, 'voice', ${x.caption}, ${x.audience}, 'published', ${key}, ${audio.seconds}, ${audio.kind}, ${x.clientId}, now())
      on conflict (author_id, client_id) where client_id is not null do nothing
      returning id`);
    if (!ins.rows[0]) {
      await dropFiles([key]); // a concurrent retry won
      const ex = await existingByClient(me, x.clientId);
      return dto(me, ex?.id ?? id);
    }
    return dto(me, id);
  }

  async function voiceUpload(me: string, buf: Buffer, m: VoiceMeta): Promise<PostDto> {
    const dup = await existingByClient(me, m.clientId);
    if (dup) return dto(me, dup.id);
    const caption = cleanCaption(m.caption);
    const a = await processVoiceIntro(buf, MAX_POST_VOICE_SECONDS, MAX_POST_AUDIO_BYTES);
    // An upload is only ever labelled natural: "musical" comes exclusively from the voice engine.
    return insertVoice(
      me,
      { parent: null, audience: m.audience, caption, clientId: m.clientId },
      { ...a, kind: "natural" },
    );
  }
  async function voiceImport(me: string, savedId: string, m: VoiceMeta): Promise<PostDto> {
    const dup = await existingByClient(me, m.clientId);
    if (dup) return dto(me, dup.id);
    const caption = cleanCaption(m.caption);
    const raw = await fetchSavedMusicalAudio(env, savedId);
    const a = await processVoiceIntro(raw, MAX_POST_VOICE_SECONDS, MAX_POST_AUDIO_BYTES);
    return insertVoice(
      me,
      { parent: null, audience: m.audience, caption, clientId: m.clientId },
      { ...a, kind: "musical" },
    );
  }

  // ── Replies ──────────────────────────────────────────────────────────────
  async function replyTarget(me: string, postId: string): Promise<string> {
    const t = await row(me, postId); // visibility incl. blocks: a blocked person can't reply
    if (t.status !== "published") throw NOT_FOUND();
    return t.parent_id ?? t.id;
  }
  async function replyText(
    me: string,
    postId: string,
    i: { body: string; clientId: string },
  ): Promise<PostDto> {
    const root = await replyTarget(me, postId);
    const body = cleanText(i.body, REPLY_TEXT_MAX);
    const id = randomUUID();
    await db.execute(sql`
      insert into posts (id, author_id, parent_id, kind, body, status, client_id, published_at)
      values (${id}, ${me}, ${root}, 'text', ${body}, 'published', ${i.clientId}, now())
      on conflict (author_id, client_id) where client_id is not null do nothing`);
    const ex = await existingByClient(me, i.clientId);
    return dto(me, ex?.id ?? id);
  }
  async function replyVoiceUpload(
    me: string,
    postId: string,
    buf: Buffer,
    clientId: string,
  ): Promise<PostDto> {
    const root = await replyTarget(me, postId);
    const dup = await existingByClient(me, clientId);
    if (dup) return dto(me, dup.id);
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
    const root = await replyTarget(me, postId);
    const dup = await existingByClient(me, clientId);
    if (dup) return dto(me, dup.id);
    const raw = await fetchSavedMusicalAudio(env, savedId);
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
    const cleanup = () => rm(f.dir, { recursive: true, force: true });
    try {
      const dup = await existingByClient(me, m.clientId);
      if (dup && dup.status !== "failed") {
        await cleanup();
        return dto(me, dup.id);
      }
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
    media,
    forReport,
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
