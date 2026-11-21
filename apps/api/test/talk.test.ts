import { createServer, type Server } from "node:http";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { purgeAccounts } from "../src/modules/auth/purge";
import { maintainTalk } from "../src/modules/talk/maintenance";
import { type Ctx, makePerson, type Person } from "./client";
import { createTestContext, TEST_DATABASE_URL } from "./helpers";
import { ogg, wav } from "./media-fixtures";
import { cid, openDirect, say } from "./talk-helpers";

const d = TEST_DATABASE_URL ? describe : describe.skip;
const OPEN = { whoCanMessage: "everyone", whoCanInvite: "everyone" };

d("TALK: private messaging, groups and reports (integration)", () => {
  let ctx: Ctx;
  let engine: Server;
  let engineUrl: string;
  const engineAudio: { buf: Buffer } = { buf: Buffer.alloc(0) };
  beforeAll(async () => {
    engineAudio.buf = wav(2); // the studio's real output is MP3; the API re-encodes whatever it gets
    engine = createServer((req, res) => {
      if (/^\/v1\/saved\/[0-9a-f]{32}\/audio\.mp3$/.test(req.url ?? "")) {
        res.writeHead(200, { "content-type": "audio/mpeg" }).end(engineAudio.buf);
      } else res.writeHead(404).end();
    });
    await new Promise<void>((r) => engine.listen(0, "127.0.0.1", r));
    engineUrl = `http://127.0.0.1:${(engine.address() as { port: number }).port}`;
    ctx = await createTestContext({ VOICE_ENGINE_URL: engineUrl });
  });
  afterAll(async () => {
    await ctx.close();
    engine.close();
  });

  const pair = async () => {
    const a = await makePerson(ctx, { prefs: OPEN });
    const b = await makePerson(ctx, { prefs: OPEN });
    return { a, b, conv: await openDirect(a, b) };
  };
  const msgs = async (p: Person, conv: string, qs = "") =>
    (await p.client.get(`/v1/conversations/${conv}/messages${qs}`)).json() as {
      messages: {
        id: string;
        seq: number;
        body: string | null;
        mine: boolean;
        read: boolean | null;
        deleted: unknown;
        voice: { kind: string; seconds: number; url: string } | null;
      }[];
      hasMore: boolean;
    };

  describe("starting a conversation", () => {
    it("respects the recipient's 'who can message me' setting", async () => {
      const a = await makePerson(ctx);
      const b = await makePerson(ctx); // default: only people they follow
      const r = await a.client.post("/v1/conversations", { username: b.username });
      expect(r.statusCode).toBe(403);
      // b follows a → a may now message b
      expect((await b.client.post(`/v1/users/${a.username}/follow`)).statusCode).toBe(200);
      expect((await a.client.post("/v1/conversations", { username: b.username })).statusCode).toBe(
        200,
      );
    });
    it("is one conversation per pair, whoever starts it", async () => {
      const { a, b, conv } = await pair();
      const again = await b.client.post("/v1/conversations", { username: a.username });
      expect(again.json().conversation.id).toBe(conv);
      expect((await a.client.post("/v1/conversations", { username: a.username })).statusCode).toBe(
        404,
      );
    });
    it("needs a signed-in, verified account", async () => {
      const { b } = await pair();
      const anon = await makePerson(ctx, { verify: false });
      expect(
        (await anon.client.post("/v1/conversations", { username: b.username })).statusCode,
      ).toBe(403);
      const { Client } = await import("./client");
      expect((await new Client(ctx.app).get("/v1/conversations")).statusCode).toBe(401);
    });
    it("hides accounts that are blocked either way", async () => {
      const a = await makePerson(ctx, { prefs: OPEN });
      const b = await makePerson(ctx, { prefs: OPEN });
      await b.client.post(`/v1/users/${a.username}/block`);
      expect((await a.client.post("/v1/conversations", { username: b.username })).statusCode).toBe(
        404,
      );
    });
  });

  describe("text messages", () => {
    it("sends, orders, pages and de-duplicates retries", async () => {
      const { a, b, conv } = await pair();
      const id1 = cid();
      const first = await say(a, conv, "one", id1);
      const retry = await say(a, conv, "one", id1);
      expect(retry.json().message.id).toBe(first.json().message.id);
      await say(b, conv, "two");
      await say(a, conv, "three");
      await say(b, conv, "four");
      const all = await msgs(a, conv);
      expect(all.messages.map((m) => m.body)).toEqual(["one", "two", "three", "four"]);
      const older = await msgs(a, conv, `?limit=2`);
      expect(older.messages.map((m) => m.body)).toEqual(["three", "four"]);
      expect(older.hasMore).toBe(true);
      const prev = await msgs(a, conv, `?limit=2&before=${older.messages[0]?.seq}`);
      expect(prev.messages.map((m) => m.body)).toEqual(["one", "two"]);
      const newer = await msgs(a, conv, `?after=${all.messages[1]?.seq}`);
      expect(newer.messages.map((m) => m.body)).toEqual(["three", "four"]);
    });
    it("validates content on the server", async () => {
      const { a, conv } = await pair();
      expect((await say(a, conv, "   ")).statusCode).toBe(400);
      expect((await say(a, conv, "x".repeat(2001))).statusCode).toBe(400);
      expect((await say(a, conv, "hi‮evil")).statusCode).toBe(400);
      expect(
        (
          await a.client.post(`/v1/conversations/${conv}/messages`, {
            body: "hi",
            clientId: "nope",
          })
        ).statusCode,
      ).toBe(400);
      expect((await say(a, conv, "line one\nline two")).statusCode).toBe(201);
    });
    it("limits a first-time sender until the other person replies", async () => {
      const { a, b, conv } = await pair();
      for (let i = 0; i < 3; i++) expect((await say(a, conv, `m${i}`)).statusCode).toBe(201);
      expect((await say(a, conv, "m4")).statusCode).toBe(429);
      expect((await say(b, conv, "hey")).statusCode).toBe(201);
      expect((await say(a, conv, "m4")).statusCode).toBe(201);
    });
    it("counts deleted messages toward that limit", async () => {
      const { a, conv } = await pair();
      for (let i = 0; i < 3; i++) {
        const r = await say(a, conv, `m${i}`);
        await a.client.del(`/v1/messages/${r.json().message.id}?scope=everyone`);
      }
      expect((await say(a, conv, "again")).statusCode).toBe(429);
    });
  });

  describe("participant-only access", () => {
    it("shows nothing to people outside the conversation", async () => {
      const { a, conv } = await pair();
      const sent = (await say(a, conv, "secret")).json().message;
      const x = await makePerson(ctx, { prefs: OPEN });
      expect((await x.client.get(`/v1/conversations/${conv}`)).statusCode).toBe(404);
      expect((await x.client.get(`/v1/conversations/${conv}/messages`)).statusCode).toBe(404);
      expect((await say(x, conv, "intrude")).statusCode).toBe(404);
      expect((await x.client.post(`/v1/conversations/${conv}/read`, {})).statusCode).toBe(404);
      expect((await x.client.del(`/v1/messages/${sent.id}?scope=everyone`)).statusCode).toBe(404);
      expect((await x.client.get(`/v1/messages/${sent.id}/audio`)).statusCode).toBe(404);
      expect((await x.client.get("/v1/conversations")).json().conversations).toEqual([]);
    });
    it("blocking hides the conversation and stops messages both ways", async () => {
      const { a, b, conv } = await pair();
      await say(a, conv, "hi");
      await b.client.post(`/v1/users/${a.username}/block`);
      expect((await say(a, conv, "still there?")).statusCode).toBe(404);
      expect((await say(b, conv, "no")).statusCode).toBe(404);
      expect((await a.client.get("/v1/conversations")).json().conversations).toEqual([]);
      expect((await a.client.get(`/v1/conversations/${conv}/messages`)).statusCode).toBe(404);
    });
  });

  describe("read state, unread and controls", () => {
    it("counts unread and marks read; receipts are mutual", async () => {
      const { a, b, conv } = await pair();
      await say(a, conv, "1");
      await say(a, conv, "2");
      const list = async (p: Person) =>
        (await p.client.get("/v1/conversations")).json().conversations;
      expect((await list(b))[0].unread).toBe(2);
      expect((await list(a))[0].unread).toBe(0);
      expect((await msgs(a, conv)).messages.every((m) => m.read === false)).toBe(true);
      expect((await b.client.post(`/v1/conversations/${conv}/read`, {})).statusCode).toBe(204);
      expect((await list(b))[0].unread).toBe(0);
      expect((await msgs(a, conv)).messages.every((m) => m.read === true)).toBe(true);
      // b turns receipts off: a no longer learns anything
      await b.client.patch("/v1/me/preferences", { sendReadReceipts: false });
      await say(a, conv, "3");
      await b.client.post(`/v1/conversations/${conv}/read`, {});
      expect((await msgs(a, conv)).messages.every((m) => m.read === null)).toBe(true);
    });
    it("mutes, archives (and a new message brings it back), and clears for one side only", async () => {
      const { a, b, conv } = await pair();
      await say(a, conv, "hi");
      expect(
        (await b.client.patch(`/v1/conversations/${conv}`, { muted: true, archived: true }))
          .statusCode,
      ).toBe(204);
      expect((await b.client.get("/v1/conversations")).json().conversations).toEqual([]);
      const arch = (await b.client.get("/v1/conversations?box=archived")).json().conversations;
      expect(arch[0]).toMatchObject({ id: conv, muted: true, archived: true });
      await say(a, conv, "again");
      expect((await b.client.get("/v1/conversations")).json().conversations[0].id).toBe(conv);
      expect((await b.client.post(`/v1/conversations/${conv}/clear`)).statusCode).toBe(204);
      expect((await msgs(b, conv)).messages).toEqual([]);
      expect((await msgs(a, conv)).messages.length).toBe(2);
      await say(b, conv, "after clear");
      expect((await msgs(b, conv)).messages.map((m) => m.body)).toEqual(["after clear"]);
    });
    it("paginates the inbox", async () => {
      const me = await makePerson(ctx, { prefs: OPEN });
      for (let i = 0; i < 5; i++) {
        const o = await makePerson(ctx, { prefs: OPEN });
        const c = await openDirect(o, me);
        await say(o, c, `from ${i}`);
      }
      const p1 = (await me.client.get("/v1/conversations?limit=2")).json();
      expect(p1.conversations).toHaveLength(2);
      const p2 = (await me.client.get(`/v1/conversations?limit=2&cursor=${p1.nextCursor}`)).json();
      const p3 = (await me.client.get(`/v1/conversations?limit=2&cursor=${p2.nextCursor}`)).json();
      const ids = [...p1.conversations, ...p2.conversations, ...p3.conversations].map(
        (c: { id: string }) => c.id,
      );
      expect(new Set(ids).size).toBe(5);
      expect(p3.nextCursor).toBeNull();
      expect((await me.client.get("/v1/conversations?cursor=garbage")).statusCode).toBe(400);
    });
  });

  describe("deletion rules", () => {
    it("'delete for me' hides it only for me; 'for everyone' leaves a tombstone with no content", async () => {
      const { a, b, conv } = await pair();
      const m1 = (await say(a, conv, "keep")).json().message;
      const m2 = (await say(a, conv, "remove me")).json().message;
      expect((await b.client.del(`/v1/messages/${m1.id}?scope=me`)).statusCode).toBe(204);
      expect((await msgs(b, conv)).messages.map((m) => m.body)).toEqual(["remove me"]);
      expect((await msgs(a, conv)).messages).toHaveLength(2);
      expect((await b.client.del(`/v1/messages/${m2.id}?scope=everyone`)).statusCode).toBe(403);
      expect((await a.client.del(`/v1/messages/${m2.id}?scope=everyone`)).statusCode).toBe(204);
      const after = (await msgs(b, conv)).messages[0];
      expect(after).toMatchObject({ body: null, deleted: { by: "sender" } });
      const row = await ctx.db.execute<{ body: string | null }>(
        sql`select body from messages where id = ${m2.id}`,
      );
      expect(row.rows[0]?.body).toBeNull();
      expect((await a.client.del(`/v1/messages/${m2.id}?scope=bogus`)).statusCode).toBe(400);
    });
  });

  describe("voice messages", () => {
    const upload = (p: Person, conv: string, data: Buffer, clientId = cid(), name = "v.wav") =>
      p.client.upload(
        "POST",
        `/v1/conversations/${conv}/voice?clientId=${clientId}`,
        data,
        name,
        "audio/wav",
      );

    it("stores processed audio labelled natural and serves it only to participants, with ranges", async () => {
      const { a, b, conv } = await pair();
      const r = await upload(a, conv, wav(3));
      expect(r.statusCode, r.body).toBe(201);
      const m = r.json().message;
      expect(m.voice).toMatchObject({ kind: "natural" });
      expect(m.voice.seconds).toBeGreaterThanOrEqual(2);
      const key = (
        await ctx.db.execute<{ voice_key: string }>(
          sql`select voice_key from messages where id = ${m.id}`,
        )
      ).rows[0]?.voice_key as string;
      expect(key).toBe(`messages/${conv}/${m.id}.mp3`);
      const full = await b.client.get(`/v1/messages/${m.id}/audio`);
      expect(full.statusCode).toBe(200);
      expect(full.headers["content-type"]).toBe("audio/mpeg");
      expect(full.headers["cache-control"]).toBe("private, no-store");
      const part = await b.client.req("GET", `/v1/messages/${m.id}/audio`, {
        headers: { range: "bytes=0-99" },
      });
      expect(part.statusCode).toBe(206);
      expect(part.rawPayload.length).toBe(100);
      const x = await makePerson(ctx, { prefs: OPEN });
      expect((await x.client.get(`/v1/messages/${m.id}/audio`)).statusCode).toBe(404);
      // deleting removes the file and the route
      await a.client.del(`/v1/messages/${m.id}?scope=everyone`);
      expect((ctx.storage as unknown as { files: Map<string, Buffer> }).files.has(key)).toBe(false);
      expect((await b.client.get(`/v1/messages/${m.id}/audio`)).statusCode).toBe(404);
    });
    it("de-duplicates a retried upload and rejects bad audio", async () => {
      const { a, conv } = await pair();
      const id = cid();
      const one = await upload(a, conv, wav(2), id);
      const two = await upload(a, conv, wav(2), id);
      expect(two.json().message.id).toBe(one.json().message.id);
      expect((await upload(a, conv, wav(125))).statusCode).toBe(400); // over 120 s
      expect((await upload(a, conv, Buffer.from("not audio at all"))).statusCode).toBe(400);
      const ogged = await upload(a, conv, ogg(2), cid(), "v.ogg");
      expect([201, 429]).toContain(ogged.statusCode);
    });
    it("never labels an upload musical; musical comes only from the voice studio import", async () => {
      const { a, conv } = await pair();
      const sneaky = await a.client.upload(
        "POST",
        `/v1/conversations/${conv}/voice?clientId=${cid()}&voiceKind=musical`,
        wav(2),
        "v.wav",
        "audio/wav",
      );
      expect(sneaky.json().message.voice.kind).toBe("natural");
      const imp = await a.client.post(`/v1/conversations/${conv}/voice-import`, {
        savedId: "a".repeat(32),
        clientId: cid(),
      });
      expect(imp.statusCode, imp.body).toBe(201);
      expect(imp.json().message.voice.kind).toBe("musical");
      expect(
        (
          await a.client.post(`/v1/conversations/${conv}/voice-import`, {
            savedId: "zz",
            clientId: cid(),
          })
        ).statusCode,
      ).toBe(400);
    });
    it("reports the studio as unavailable instead of failing silently", async () => {
      const off = await createTestContext({ VOICE_ENGINE_URL: "" });
      try {
        const a = await makePerson(off, { prefs: OPEN });
        const b = await makePerson(off, { prefs: OPEN });
        const conv = await openDirect(a, b);
        const r = await a.client.post(`/v1/conversations/${conv}/voice-import`, {
          savedId: "a".repeat(32),
          clientId: cid(),
        });
        expect(r.statusCode).toBe(503);
      } finally {
        await off.close();
      }
    });
  });

  describe("invitations open a conversation", () => {
    it("accepting an invitation creates an established direct conversation", async () => {
      const a = await makePerson(ctx, {
        prefs: { whoCanInvite: "everyone", whoCanMessage: "nobody" },
      });
      const b = await makePerson(ctx, {
        prefs: { whoCanInvite: "everyone", whoCanMessage: "nobody" },
      });
      await ctx.db.execute(sql`update users set created_at = now() - interval '3 days'`);
      expect((await a.client.post("/v1/conversations", { username: b.username })).statusCode).toBe(
        403,
      );
      const inv = await a.client.post("/v1/invitations", { username: b.username });
      expect(inv.statusCode, inv.body).toBe(201);
      const id = inv.json().invitation.id;
      expect((await b.client.post(`/v1/invitations/${id}/accept`)).statusCode).toBeLessThan(300);
      const r = await a.client.post("/v1/conversations", { username: b.username });
      expect(r.statusCode).toBe(200);
      expect(r.json().conversation).toMatchObject({ established: true, canCall: true });
    });
  });

  describe("groups", () => {
    const mk = async () => {
      const owner = await makePerson(ctx, { prefs: OPEN });
      const m1 = await makePerson(ctx, { prefs: OPEN });
      const m2 = await makePerson(ctx, { prefs: OPEN });
      const r = await owner.client.post("/v1/groups", {
        title: "Book club",
        usernames: [m1.username, m2.username],
      });
      expect(r.statusCode, r.body).toBe(201);
      return { owner, m1, m2, id: r.json().conversation.id as string };
    };
    it("needs acceptance: invitees see nothing until they join", async () => {
      const { owner, m1, id } = await mk();
      await say(owner, id, "welcome");
      const inbox = (await m1.client.get("/v1/conversations")).json().conversations;
      expect(inbox[0]).toMatchObject({ id, invited: true, lastMessage: null });
      expect((await msgs(m1, id).catch(() => null))?.messages ?? []).toEqual([]);
      expect((await say(m1, id, "too early")).statusCode).toBe(404);
      expect((await m1.client.post(`/v1/groups/${id}/accept`)).statusCode).toBe(204);
      expect((await say(m1, id, "hi all")).statusCode).toBe(201);
      // history before joining is never shown
      expect((await msgs(m1, id)).messages.map((m) => m.body)).toEqual(["hi all"]);
      expect((await msgs(owner, id)).messages.map((m) => m.body)).toEqual(["welcome", "hi all"]);
    });
    it("enforces roles: only owner/admin add or remove; admins can't remove admins", async () => {
      const { owner, m1, m2, id } = await mk();
      await m1.client.post(`/v1/groups/${id}/accept`);
      await m2.client.post(`/v1/groups/${id}/accept`);
      const extra = await makePerson(ctx, { prefs: OPEN });
      expect(
        (await m1.client.post(`/v1/groups/${id}/members`, { username: extra.username })).statusCode,
      ).toBe(403);
      expect((await m1.client.patch(`/v1/groups/${id}`, { title: "x" })).statusCode).toBe(403);
      expect(
        (await m1.client.patch(`/v1/groups/${id}/members/${m2.username}`, { role: "admin" }))
          .statusCode,
      ).toBe(403);
      expect(
        (await owner.client.patch(`/v1/groups/${id}/members/${m1.username}`, { role: "admin" }))
          .statusCode,
      ).toBe(204);
      expect(
        (await owner.client.patch(`/v1/groups/${id}/members/${m2.username}`, { role: "admin" }))
          .statusCode,
      ).toBe(204);
      expect(
        (await m1.client.post(`/v1/groups/${id}/members`, { username: extra.username })).statusCode,
      ).toBe(204);
      expect((await m1.client.del(`/v1/groups/${id}/members/${m2.username}`)).statusCode).toBe(403);
      expect((await m1.client.del(`/v1/groups/${id}/members/${owner.username}`)).statusCode).toBe(
        403,
      );
      expect((await owner.client.del(`/v1/groups/${id}/members/${m2.username}`)).statusCode).toBe(
        204,
      );
      expect((await m2.client.get(`/v1/conversations/${id}`)).statusCode).toBe(404);
      expect((await m1.client.patch(`/v1/groups/${id}`, { title: "Renamed" })).statusCode).toBe(
        204,
      );
      expect((await owner.client.get(`/v1/conversations/${id}`)).json().conversation.title).toBe(
        "Renamed",
      );
    });
    it("admins moderate messages in the group; members can't", async () => {
      const { owner, m1, m2, id } = await mk();
      await m1.client.post(`/v1/groups/${id}/accept`);
      await m2.client.post(`/v1/groups/${id}/accept`);
      const bad = (await say(m1, id, "rude")).json().message;
      expect((await m2.client.del(`/v1/messages/${bad.id}?scope=everyone`)).statusCode).toBe(403);
      expect((await owner.client.del(`/v1/messages/${bad.id}?scope=everyone`)).statusCode).toBe(
        204,
      );
      expect((await msgs(m2, id)).messages[0]).toMatchObject({ deleted: { by: "admin" } });
    });
    it("caps size, refuses private invitees generically, and respects blocks", async () => {
      const owner = await makePerson(ctx, { prefs: OPEN });
      const closed = await makePerson(ctx, { prefs: { whoCanInvite: "nobody" } });
      const blocker = await makePerson(ctx, { prefs: OPEN });
      await blocker.client.post(`/v1/users/${owner.username}/block`);
      const open1 = await makePerson(ctx, { prefs: OPEN });
      const a = await owner.client.post("/v1/groups", { title: "g", usernames: [closed.username] });
      const b = await owner.client.post("/v1/groups", {
        title: "g",
        usernames: [blocker.username],
      });
      expect(a.statusCode).toBe(403);
      expect(b.statusCode).toBe(403);
      expect(a.json().error.message).toBe(b.json().error.message); // no hint about why
      expect(
        (
          await owner.client.post("/v1/groups", {
            title: "g",
            usernames: [open1.username, closed.username],
          })
        ).statusCode,
      ).toBe(403);
      const none = await ctx.db.execute<{ n: number }>(
        sql`select count(*)::int n from conversations where kind = 'group' and created_by = ${owner.userId}`,
      );
      expect(none.rows[0]?.n).toBe(0); // all-or-nothing
      const many = await Promise.all(
        Array.from({ length: 9 }, () => makePerson(ctx, { prefs: OPEN })),
      );
      const full = await owner.client.post("/v1/groups", {
        title: "full",
        usernames: many.map((m) => m.username),
      });
      expect(full.statusCode).toBe(201);
      expect(
        (
          await owner.client.post(`/v1/groups/${full.json().conversation.id}/members`, {
            username: open1.username,
          })
        ).statusCode,
      ).toBe(409);
    });
    it("transfers ownership when the owner leaves and removes the group (and its audio) when empty", async () => {
      const { owner, m1, m2, id } = await mk();
      await m1.client.post(`/v1/groups/${id}/accept`);
      await m2.client.post(`/v1/groups/${id}/accept`);
      const v = (
        await owner.client.upload(
          "POST",
          `/v1/conversations/${id}/voice?clientId=${cid()}`,
          wav(2),
          "v.wav",
          "audio/wav",
        )
      ).json().message;
      const key = `messages/${id}/${v.id}.mp3`;
      expect((ctx.storage as unknown as { files: Map<string, Buffer> }).files.has(key)).toBe(true);
      expect((await owner.client.post(`/v1/conversations/${id}/leave`)).statusCode).toBe(204);
      expect((await owner.client.get(`/v1/conversations/${id}`)).statusCode).toBe(404);
      const d1 = (await m1.client.get(`/v1/conversations/${id}`)).json().conversation;
      expect(d1.members.filter((m: { role: string }) => m.role === "owner")).toHaveLength(1);
      await m1.client.post(`/v1/conversations/${id}/leave`);
      await m2.client.post(`/v1/conversations/${id}/leave`);
      const gone = await ctx.db.execute(sql`select 1 from conversations where id = ${id}`);
      expect(gone.rows).toHaveLength(0);
      expect((ctx.storage as unknown as { files: Map<string, Buffer> }).files.has(key)).toBe(false);
    });
    it("declining an invitation, and removed people can be re-invited", async () => {
      const { owner, m1, id } = await mk();
      expect((await m1.client.post(`/v1/groups/${id}/decline`)).statusCode).toBe(204);
      expect((await m1.client.get(`/v1/conversations/${id}`)).statusCode).toBe(404);
      expect(
        (await owner.client.post(`/v1/groups/${id}/members`, { username: m1.username })).statusCode,
      ).toBe(204);
      expect((await m1.client.post(`/v1/groups/${id}/accept`)).statusCode).toBe(204);
    });
    it("won't leave a direct conversation", async () => {
      const { a, conv } = await pair();
      expect((await a.client.post(`/v1/conversations/${conv}/leave`)).statusCode).toBe(404);
    });
  });

  describe("reports", () => {
    it("keeps a snapshot and a copy of a reported voice message, even if it is deleted", async () => {
      const { a, b, conv } = await pair();
      const v = (
        await a.client.upload(
          "POST",
          `/v1/conversations/${conv}/voice?clientId=${cid()}`,
          wav(2),
          "v.wav",
          "audio/wav",
        )
      ).json().message;
      const r = await b.client.post("/v1/reports", {
        target: "message",
        id: v.id,
        reason: "harassment",
        details: "no",
      });
      expect(r.statusCode, r.body).toBe(201);
      await a.client.del(`/v1/messages/${v.id}?scope=everyone`);
      const row = (
        await ctx.db.execute<{ evidence_key: string; snapshot: { kind: string } }>(
          sql`select evidence_key, snapshot from reports where id = ${r.json().id}`,
        )
      ).rows[0];
      expect(row?.snapshot.kind).toBe("voice");
      expect(
        (ctx.storage as unknown as { files: Map<string, Buffer> }).files.has(
          row?.evidence_key as string,
        ),
      ).toBe(true);
    });
    it("de-duplicates, supports 'also block', and rejects self-reports and outsiders", async () => {
      const { a, b, conv } = await pair();
      const m = (await say(a, conv, "bad")).json().message;
      const r1 = await b.client.post("/v1/reports", {
        target: "message",
        id: m.id,
        reason: "spam",
      });
      expect(
        (await a.client.post("/v1/reports", { target: "message", id: m.id, reason: "spam" }))
          .statusCode,
      ).toBe(400);
      const r2 = await b.client.post("/v1/reports", {
        target: "message",
        id: m.id,
        reason: "spam",
        block: true,
      });
      expect(r2.json().id).toBe(r1.json().id);
      expect((await b.client.get("/v1/conversations")).json().conversations).toEqual([]); // blocked
      const x = await makePerson(ctx, { prefs: OPEN });
      expect(
        (await x.client.post("/v1/reports", { target: "message", id: m.id, reason: "spam" }))
          .statusCode,
      ).toBe(404);
      expect(
        (
          await x.client.post("/v1/reports", {
            target: "user",
            id: a.username,
            reason: "impersonation",
          })
        ).statusCode,
      ).toBe(201);
      expect(
        (await x.client.post("/v1/reports", { target: "user", id: a.username, reason: "nonsense" }))
          .statusCode,
      ).toBe(400);
    });
    it("caps reports per day", async () => {
      const p = await makePerson(ctx, { prefs: OPEN });
      const targets = await Promise.all(
        Array.from({ length: 21 }, () => makePerson(ctx, { prefs: OPEN })),
      );
      const codes: number[] = [];
      for (const t of targets)
        codes.push(
          (await p.client.post("/v1/reports", { target: "user", id: t.username, reason: "spam" }))
            .statusCode,
        );
      expect(codes.filter((c) => c === 201)).toHaveLength(20);
      expect(codes.at(-1)).toBe(429);
    });
  });

  describe("account purge", () => {
    it("removes a purged person's voice files and unreachable conversations", async () => {
      const { a, b, conv } = await pair();
      const v = (
        await a.client.upload(
          "POST",
          `/v1/conversations/${conv}/voice?clientId=${cid()}`,
          wav(2),
          "v.wav",
          "audio/wav",
        )
      ).json().message;
      const key = `messages/${conv}/${v.id}.mp3`;
      await a.client
        .post("/v1/me/delete", { password: "violet-lantern-orbit-42" })
        .catch(() => null);
      await ctx.db.execute(
        sql`update users set status = 'pending_deletion', deletion_requested_at = now() - interval '60 days' where id = ${a.userId}`,
      );
      await purgeAccounts({ ...ctx, log: { info() {} } } as never);
      const files = (ctx.storage as unknown as { files: Map<string, Buffer> }).files;
      expect(files.has(key)).toBe(false);
      const r = await maintainTalk(ctx);
      expect(r.conversationsRemoved).toBeGreaterThanOrEqual(1);
      expect((await b.client.get(`/v1/conversations/${conv}`)).statusCode).toBe(404);
    });
  });
});
