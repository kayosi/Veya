import { randomBytes } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import {
  clientIdSchema,
  continueSchema,
  createReplyTextSchema,
  createTextPostSchema,
  feedQuerySchema,
  importVoicePostSchema,
  importVoiceReplySchema,
  MAX_POST_IMAGE_BYTES,
  MAX_VIDEO_BYTES,
  reactionSchema,
  updatePostSchema,
  uploadQuerySchema,
} from "@veya/shared";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { AppContext } from "../../lib/context";
import { AppError, validate } from "../../lib/errors";
import { HOUR, limit, MIN } from "../../lib/limits";
import { MAX_POST_AUDIO_BYTES, parseRange } from "../../lib/media";
import { authGuard } from "../auth/session";
import { createInvitationService } from "../meet/invitations";
import { notifierFor } from "../notifications/notifier";
import { createUserService } from "../users/service";
import { createEngagementService } from "./engagement";
import { expressFor } from "./service";

const idParam = z.object({ id: z.uuid() });
const pageQuery = z.object({
  cursor: z.string().max(300).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
const DAY = 24 * HOUR;

export async function expressRoutes(app: FastifyInstance, ctx: AppContext) {
  const { env } = ctx;
  const posts = expressFor(ctx);
  const avatarUrl = (u: string, k: string | null) =>
    k ? `/v1/users/${u}/avatar?v=${k.split("/").pop()?.slice(0, 8)}` : null;
  const engage = createEngagementService(
    ctx,
    posts,
    createInvitationService(ctx.db, createUserService(ctx), avatarUrl, notifierFor(ctx)),
  );
  const verified = { preHandler: authGuard({ requireVerifiedEmail: true }) };
  const me = (req: FastifyRequest) => (req.auth as NonNullable<typeof req.auth>).userId;
  /** Anonymous visitors read public posts; a signed-in but suspended account is treated as anonymous. */
  const viewer = (req: FastifyRequest): string | null =>
    req.auth?.status === "active" ? req.auth.userId : null;
  const id = (req: FastifyRequest) => validate(idParam, req.params).id;

  app.addHook("onReady", async () => {
    const n = await posts.recover().catch((e) => {
      ctx.log.error({ err: e }, "post recovery failed");
      return 0;
    });
    if (n > 0)
      ctx.log.warn({ interrupted: n }, "videos interrupted by a restart were marked failed");
  });

  async function readFile(req: FastifyRequest, maxBytes: number): Promise<Buffer> {
    const file = await req.file({ limits: { fileSize: maxBytes } });
    if (!file)
      throw new AppError("VALIDATION_ERROR", "The request is invalid.", [
        { path: "file", message: "Choose a file." },
      ]);
    const buf = await file.toBuffer();
    if (file.file.truncated) throw new AppError("PAYLOAD_TOO_LARGE", "That file is too large.");
    return buf;
  }

  // ── Feeds and single posts (readable without an account) ────────────────
  app.get("/v1/posts", { ...limit(env, 240, MIN) }, async (req, reply) => {
    const q = validate(feedQuerySchema, req.query ?? {});
    reply.header("cache-control", "private, no-store");
    return posts.feed(viewer(req), q);
  });
  app.get("/v1/posts/:id", { ...limit(env, 240, MIN) }, async (req, reply) => {
    reply.header("cache-control", "private, no-store");
    return { post: await posts.get(viewer(req), id(req)) };
  });
  app.get("/v1/posts/:id/replies", { ...limit(env, 240, MIN) }, async (req, reply) => {
    const q = validate(pageQuery, req.query ?? {});
    reply.header("cache-control", "private, no-store");
    return posts.replies(viewer(req), id(req), q);
  });

  // ── Text posts, drafts, edits ───────────────────────────────────────────
  app.post("/v1/posts", { ...verified, ...limit(env, 30, HOUR, true) }, async (req, reply) => {
    const b = validate(createTextPostSchema, req.body);
    return reply.code(201).send({ post: await posts.createText(me(req), b) });
  });
  app.patch("/v1/posts/:id", { ...verified, ...limit(env, 60, HOUR, true) }, async (req) => {
    const b = validate(updatePostSchema, req.body);
    return { post: await posts.update(me(req), id(req), b) };
  });
  app.post(
    "/v1/posts/:id/publish",
    { ...verified, ...limit(env, 30, HOUR, true) },
    async (req) => ({
      post: await posts.publish(me(req), id(req)),
    }),
  );
  app.post(
    "/v1/posts/:id/image",
    { ...verified, ...limit(env, 30, HOUR, true), bodyLimit: MAX_POST_IMAGE_BYTES + 512 * 1024 },
    async (req) => {
      const buf = await readFile(req, MAX_POST_IMAGE_BYTES);
      return { post: await posts.setImage(me(req), id(req), buf) };
    },
  );
  app.delete("/v1/posts/:id/image", verified, async (req) => ({
    post: await posts.removeImage(me(req), id(req)),
  }));
  app.delete("/v1/posts/:id", verified, async (req, reply) => {
    await posts.remove(me(req), id(req));
    return reply.code(204).send();
  });

  // ── Voice posts ─────────────────────────────────────────────────────────
  app.post(
    "/v1/posts/voice",
    { ...verified, ...limit(env, 30, HOUR, true), bodyLimit: MAX_POST_AUDIO_BYTES + 512 * 1024 },
    async (req, reply) => {
      const q = validate(uploadQuerySchema, req.query ?? {});
      const buf = await readFile(req, MAX_POST_AUDIO_BYTES);
      return reply.code(201).send({ post: await posts.voiceUpload(me(req), buf, q) });
    },
  );
  app.post(
    "/v1/posts/voice-import",
    { ...verified, ...limit(env, 30, HOUR, true) },
    async (req, reply) => {
      const b = validate(importVoicePostSchema, req.body);
      return reply.code(201).send({ post: await posts.voiceImport(me(req), b.savedId, b) });
    },
  );

  // ── Video posts ─────────────────────────────────────────────────────────
  app.post(
    "/v1/posts/video",
    {
      ...verified,
      ...limit(env, 10, DAY, true),
      bodyLimit: MAX_VIDEO_BYTES + 1024 * 1024,
    },
    async (req, reply) => {
      const q = validate(uploadQuerySchema, req.query ?? {});
      const file = await req.file({ limits: { fileSize: MAX_VIDEO_BYTES } });
      if (!file)
        throw new AppError("VALIDATION_ERROR", "The request is invalid.", [
          { path: "file", message: "Choose a video." },
        ]);
      // Stream to disk: a 60 MB upload never sits in memory.
      const dir = await mkdtemp(join(tmpdir(), "veya-vid-"));
      const path = join(dir, `in-${randomBytes(6).toString("hex")}`);
      try {
        await pipeline(file.file, createWriteStream(path, { mode: 0o600 }));
        if (file.file.truncated)
          throw new AppError("PAYLOAD_TOO_LARGE", "That video is too large (max 60 MB).");
      } catch (err) {
        await rm(dir, { recursive: true, force: true });
        throw err;
      }
      // createVideo owns `dir` from here and always removes it.
      return reply.code(202).send({ post: await posts.createVideo(me(req), { dir, path }, q) });
    },
  );

  // ── Replies ─────────────────────────────────────────────────────────────
  const replyLimit = { ...verified, ...limit(env, 60, HOUR, true) };
  app.post("/v1/posts/:id/replies", replyLimit, async (req, reply) => {
    const b = validate(createReplyTextSchema, req.body);
    return reply.code(201).send({ reply: await posts.replyText(me(req), id(req), b) });
  });
  app.post(
    "/v1/posts/:id/replies/voice",
    { ...replyLimit, bodyLimit: MAX_POST_AUDIO_BYTES + 512 * 1024 },
    async (req, reply) => {
      const clientId = validate(clientIdSchema, (req.query as { clientId?: string }).clientId);
      const buf = await readFile(req, MAX_POST_AUDIO_BYTES);
      return reply
        .code(201)
        .send({ reply: await posts.replyVoiceUpload(me(req), id(req), buf, clientId) });
    },
  );
  app.post("/v1/posts/:id/replies/voice-import", replyLimit, async (req, reply) => {
    const b = validate(importVoiceReplySchema, req.body);
    return reply
      .code(201)
      .send({ reply: await posts.replyVoiceImport(me(req), id(req), b.savedId, b.clientId) });
  });

  // ── Reactions, reposts, style sharing, moving into private conversation ──
  const reactLimit = { ...verified, ...limit(env, 120, HOUR, true) };
  app.put("/v1/posts/:id/reaction", reactLimit, async (req) => {
    const b = validate(reactionSchema, req.body);
    return { post: await engage.react(me(req), id(req), b.kind) };
  });
  app.delete("/v1/posts/:id/reaction", reactLimit, async (req, reply) => {
    await engage.unreact(me(req), id(req));
    return reply.code(204).send();
  });
  app.get(
    "/v1/posts/:id/reactions",
    { ...verified, ...limit(env, 120, MIN, true) },
    async (req) => {
      const q = validate(pageQuery, req.query ?? {});
      return engage.reactors(me(req), id(req), q.cursor, q.limit);
    },
  );
  const repostLimit = { ...verified, ...limit(env, 30, HOUR, true) };
  app.put("/v1/posts/:id/repost", repostLimit, async (req) => ({
    post: await engage.repost(me(req), id(req)),
  }));
  app.delete("/v1/posts/:id/repost", repostLimit, async (req, reply) => {
    await engage.unrepost(me(req), id(req));
    return reply.code(204).send();
  });
  app.get("/v1/posts/:id/style", { ...verified, ...limit(env, 60, MIN, true) }, async (req) => ({
    style: await engage.style(me(req), id(req)),
  }));
  app.post(
    "/v1/posts/:id/continue",
    { ...verified, ...limit(env, 30, HOUR, true) },
    async (req) => {
      const b = validate(continueSchema, req.body ?? {});
      return { result: await engage.continuePrivately(me(req), id(req), b.note) };
    },
  );

  // ── Media (access is decided per request; ranges for audio/video seeking) ─
  async function serve(
    req: FastifyRequest,
    reply: FastifyReply,
    which: "audio" | "video" | "thumb" | "image",
  ) {
    const m = await posts.media(viewer(req), id(req), which);
    reply
      .header("cache-control", m.cache)
      .header("x-content-type-options", "nosniff")
      // The web app is a different origin; media elements need this (the session cookie still decides access).
      .header("cross-origin-resource-policy", "cross-origin")
      .header("content-type", m.contentType)
      .header("accept-ranges", "bytes");
    const range = parseRange(req.headers.range, m.data.length);
    if (range === "invalid")
      return reply.code(416).header("content-range", `bytes */${m.data.length}`).send();
    if (range)
      return reply
        .code(206)
        .header("content-range", `bytes ${range.start}-${range.end}/${m.data.length}`)
        .send(m.data.subarray(range.start, range.end + 1));
    return reply.send(m.data);
  }
  const mediaLimit = limit(env, 600, MIN);
  app.get("/v1/posts/:id/audio", mediaLimit, (req, reply) => serve(req, reply, "audio"));
  app.get("/v1/posts/:id/video", mediaLimit, (req, reply) => serve(req, reply, "video"));
  app.get("/v1/posts/:id/thumb", mediaLimit, (req, reply) => serve(req, reply, "thumb"));
  app.get("/v1/posts/:id/image", mediaLimit, (req, reply) => serve(req, reply, "image"));
}
