import websocket from "@fastify/websocket";
import {
  addMemberSchema,
  clientFrameSchema,
  clientIdSchema,
  conversationSettingsSchema,
  createGroupSchema,
  createReportSchema,
  deleteScopeSchema,
  importVoiceMessageSchema,
  markReadSchema,
  renameGroupSchema,
  type ServerEvent,
  sendTextSchema,
  setRoleSchema,
  startDirectSchema,
} from "@veya/shared";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { AppContext } from "../../lib/context";
import { AppError, validate } from "../../lib/errors";
import { HOUR, limit, MIN } from "../../lib/limits";
import { parseRange } from "../../lib/media";
import { authGuard } from "../auth/session";
import { expressFor } from "../express/service";
import { createUserService } from "../users/service";
import { createCallService } from "./calls";
import { createGroupService } from "./groups";
import { createReportService } from "./reports";
import { createTalkService } from "./service";

const idParam = z.object({ id: z.uuid() });
const pageQuery = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(30),
  before: z.coerce.number().int().min(1).optional(),
  after: z.coerce.number().int().min(0).optional(),
});

const PING_MS = 25_000;
const DEAD_MS = 60_000;
const FRAME_WINDOW_MS = 10_000;
const FRAME_MAX = 300;

export async function talkRoutes(app: FastifyInstance, ctx: AppContext) {
  const { env, hub } = ctx;
  const users = createUserService(ctx);
  const talk = createTalkService(ctx, users);
  const groups = createGroupService(ctx, users, talk);
  const reports = createReportService(ctx, users, talk, expressFor(ctx));
  const calls = createCallService(ctx, talk);
  ctx.afterBlock.push((a, b) => calls.endBetween(a, b));

  const me = (req: FastifyRequest) => (req.auth as NonNullable<typeof req.auth>).userId;
  const verified = { preHandler: authGuard({ requireVerifiedEmail: true }) };
  const id = (req: FastifyRequest) => validate(idParam, req.params).id;

  await app.register(websocket, { options: { maxPayload: 32 * 1024 } });
  app.addHook("onReady", async () => {
    // A database that is down at boot must not stop the server from starting (health reports it).
    await calls.recover().catch((e) => ctx.log.error({ err: e }, "call recovery failed"));
  });
  app.addHook("onClose", async () => {
    calls.shutdown();
    hub.closeAll();
  });

  // ── Conversations ───────────────────────────────────────────────────────
  app.get("/v1/conversations", verified, async (req) => {
    const q = validate(
      z.object({
        box: z.enum(["active", "archived"]).default("active"),
        cursor: z.string().max(512).optional(),
        limit: z.coerce.number().int().min(1).max(50).default(30),
      }),
      req.query ?? {},
    );
    return talk.list(me(req), q.box, q.cursor, q.limit);
  });
  app.post("/v1/conversations", { ...verified, ...limit(env, 60, HOUR, true) }, async (req) => ({
    conversation: await talk.startDirect(me(req), validate(startDirectSchema, req.body).username),
  }));
  app.get("/v1/conversations/:id", verified, async (req) => ({
    conversation: await talk.detail(me(req), id(req)),
  }));
  app.patch("/v1/conversations/:id", verified, async (req, reply) => {
    await talk.updateSettings(me(req), id(req), validate(conversationSettingsSchema, req.body));
    return reply.code(204).send();
  });
  app.post("/v1/conversations/:id/clear", verified, async (req, reply) => {
    await talk.clear(me(req), id(req));
    return reply.code(204).send();
  });
  app.post(
    "/v1/conversations/:id/read",
    { ...verified, ...limit(env, 300, MIN, true) },
    async (req, reply) => {
      await talk.markRead(me(req), id(req), validate(markReadSchema, req.body ?? {}).upToSeq);
      return reply.code(204).send();
    },
  );
  app.post("/v1/conversations/:id/leave", verified, async (req, reply) => {
    await groups.leave(me(req), id(req));
    return reply.code(204).send();
  });

  // ── Messages ────────────────────────────────────────────────────────────
  app.get("/v1/conversations/:id/messages", verified, async (req) => {
    const q = validate(pageQuery, req.query ?? {});
    return talk.history(me(req), id(req), q);
  });
  app.post(
    "/v1/conversations/:id/messages",
    { ...verified, ...limit(env, 120, MIN, true) },
    async (req, reply) => {
      const b = validate(sendTextSchema, req.body);
      return reply
        .code(201)
        .send({ message: await talk.sendText(me(req), id(req), b.body, b.clientId) });
    },
  );
  app.post(
    "/v1/conversations/:id/voice",
    { ...verified, ...limit(env, 30, MIN, true), bodyLimit: 6 * 1024 * 1024 },
    async (req, reply) => {
      const clientId = validate(clientIdSchema, (req.query as { clientId?: string }).clientId);
      const file = await req.file();
      if (!file)
        throw new AppError("VALIDATION_ERROR", "The request is invalid.", [
          { path: "file", message: "Choose a recording." },
        ]);
      const buf = await file.toBuffer();
      return reply
        .code(201)
        .send({ message: await talk.sendUploadedVoice(me(req), id(req), buf, clientId) });
    },
  );
  app.post(
    "/v1/conversations/:id/voice-import",
    { ...verified, ...limit(env, 20, MIN, true) },
    async (req, reply) => {
      const b = validate(importVoiceMessageSchema, req.body);
      return reply
        .code(201)
        .send({ message: await talk.sendSavedMusical(me(req), id(req), b.savedId, b.clientId) });
    },
  );
  app.get(
    "/v1/messages/:id/audio",
    { ...verified, ...limit(env, 300, MIN, true) },
    async (req, reply) => {
      const data = await talk.audio(me(req), id(req));
      reply
        .header("cache-control", "private, no-store")
        .header("x-content-type-options", "nosniff")
        // The web app is a different origin; the audio element needs this (the session cookie still decides access).
        .header("cross-origin-resource-policy", "cross-origin")
        .header("content-type", "audio/mpeg")
        .header("accept-ranges", "bytes");
      const range = parseRange(req.headers.range, data.length);
      if (range === "invalid")
        return reply.code(416).header("content-range", `bytes */${data.length}`).send();
      if (range)
        return reply
          .code(206)
          .header("content-range", `bytes ${range.start}-${range.end}/${data.length}`)
          .send(data.subarray(range.start, range.end + 1));
      return reply.send(data);
    },
  );
  app.delete("/v1/messages/:id", verified, async (req, reply) => {
    const scope = validate(deleteScopeSchema, (req.query as { scope?: string }).scope ?? "me");
    await talk.deleteMessage(me(req), id(req), scope);
    return reply.code(204).send();
  });

  // ── Groups ──────────────────────────────────────────────────────────────
  app.post("/v1/groups", { ...verified, ...limit(env, 10, HOUR, true) }, async (req, reply) => {
    const b = validate(createGroupSchema, req.body);
    const cid = await groups.create(me(req), b.title, b.usernames);
    return reply.code(201).send({ conversation: await talk.detail(me(req), cid) });
  });
  app.patch("/v1/groups/:id", verified, async (req, reply) => {
    await groups.rename(me(req), id(req), validate(renameGroupSchema, req.body).title);
    return reply.code(204).send();
  });
  app.post(
    "/v1/groups/:id/members",
    { ...verified, ...limit(env, 60, HOUR, true) },
    async (req, reply) => {
      await groups.invite(me(req), id(req), validate(addMemberSchema, req.body).username);
      return reply.code(204).send();
    },
  );
  app.delete("/v1/groups/:id/members/:username", verified, async (req, reply) => {
    const { username } = validate(z.object({ username: z.string().min(1).max(40) }), req.params);
    await groups.remove(me(req), id(req), username);
    return reply.code(204).send();
  });
  app.patch("/v1/groups/:id/members/:username", verified, async (req, reply) => {
    const { username } = validate(z.object({ username: z.string().min(1).max(40) }), req.params);
    await groups.setRole(me(req), id(req), username, validate(setRoleSchema, req.body).role);
    return reply.code(204).send();
  });
  app.post("/v1/groups/:id/accept", verified, async (req, reply) => {
    await groups.respond(me(req), id(req), true);
    return reply.code(204).send();
  });
  app.post("/v1/groups/:id/decline", verified, async (req, reply) => {
    await groups.respond(me(req), id(req), false);
    return reply.code(204).send();
  });

  // ── Reports ─────────────────────────────────────────────────────────────
  app.post("/v1/reports", { ...verified, ...limit(env, 30, HOUR, true) }, async (req, reply) =>
    reply.code(201).send(await reports.create(me(req), validate(createReportSchema, req.body))),
  );

  // ── Calls ───────────────────────────────────────────────────────────────
  app.post("/v1/calls", { ...verified, ...limit(env, 30, HOUR, true) }, async (req, reply) => {
    const b = validate(z.object({ conversationId: z.uuid() }).strict(), req.body);
    return reply.code(201).send({ call: await calls.start(me(req), b.conversationId) });
  });
  app.get("/v1/calls", verified, async (req) => {
    const q = validate(
      z.object({
        cursor: z.string().max(512).optional(),
        limit: z.coerce.number().int().min(1).max(50).default(30),
      }),
      req.query ?? {},
    );
    return calls.history(me(req), q.cursor, q.limit);
  });
  app.get("/v1/calls/active", verified, async (req) => ({ call: await calls.active(me(req)) }));
  app.get("/v1/calls/ice-servers", { ...verified, ...limit(env, 60, MIN, true) }, async (req) =>
    calls.iceServers(me(req)),
  );
  app.post("/v1/calls/:id/accept", verified, async (req) => ({
    call: await calls.accept(me(req), id(req)),
  }));
  app.post("/v1/calls/:id/decline", verified, async (req) => ({
    call: await calls.end(me(req), id(req), "decline"),
  }));
  app.post("/v1/calls/:id/cancel", verified, async (req) => ({
    call: await calls.end(me(req), id(req), "cancel"),
  }));
  app.post("/v1/calls/:id/end", verified, async (req) => ({
    call: await calls.end(me(req), id(req), "end"),
  }));

  // ── Realtime socket ─────────────────────────────────────────────────────
  app.get(
    "/v1/realtime",
    {
      websocket: true,
      preHandler: async (req) => {
        await authGuard({ requireVerifiedEmail: true })(req);
        const origin = req.headers.origin;
        if (!origin || !env.WEB_ORIGIN.includes(origin))
          throw new AppError("FORBIDDEN", "This request came from an origin we don't trust.");
      },
    },
    (socket, req) => {
      const userId = me(req);
      const send = (e: ServerEvent) => {
        if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(e));
      };
      const unregister = hub.register(userId, {
        send: (d) => socket.send(d),
        close: (c, r) => socket.close(c, r),
      });
      send({ type: "ready", userId });

      let lastPong = Date.now();
      socket.on("pong", () => {
        lastPong = Date.now();
      });
      const timer = setInterval(() => {
        if (Date.now() - lastPong > DEAD_MS) return socket.terminate();
        try {
          socket.ping();
        } catch {
          socket.terminate();
        }
      }, PING_MS);
      timer.unref();

      let windowStart = Date.now();
      let frames = 0;
      socket.on("message", (raw: Buffer) => {
        const now = Date.now();
        if (now - windowStart > FRAME_WINDOW_MS) {
          windowStart = now;
          frames = 0;
        }
        if (++frames > FRAME_MAX) return socket.close(4009, "too many messages");
        lastPong = now;
        void (async () => {
          try {
            const frame = clientFrameSchema.parse(JSON.parse(raw.toString("utf8")));
            if (frame.type === "ping") return send({ type: "pong" });
            if (frame.type === "call.signal")
              return await calls.signal(userId, frame.callId, frame.data);
            return await calls.report(userId, frame.callId, frame.type.slice(5) as "connected");
          } catch (err) {
            if (err instanceof AppError)
              send({ type: "error", code: err.code, message: err.message });
            else
              send({
                type: "error",
                code: "VALIDATION_ERROR",
                message: "That message wasn't understood.",
              });
          }
        })();
      });
      socket.on("close", () => {
        clearInterval(timer);
        unregister();
      });
      socket.on("error", () => socket.terminate());
    },
  );
}
