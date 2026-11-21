import { createHmac } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createCallService, turnCredentials } from "../src/modules/talk/calls";
import { type Ctx, makePerson, type Person } from "./client";
import { createTestContext, TEST_DATABASE_URL } from "./helpers";
import { establishedPair, listen, openDirect, say, WsClient } from "./talk-helpers";

const d = TEST_DATABASE_URL ? describe : describe.skip;
const OPEN = { whoCanMessage: "everyone", whoCanInvite: "everyone" };

d("TALK: live calls — signaling, state and failure handling (integration, real WebSockets)", () => {
  let ctx: Ctx;
  let base: string;
  const sockets: WsClient[] = [];
  beforeAll(async () => {
    ctx = await createTestContext({ CALL_PEER_GRACE_SECONDS: "1" });
    base = await listen(ctx);
  });
  afterAll(async () => {
    for (const s of sockets) s.terminate();
    await ctx.close();
  });
  const ws = async (p: Person, o?: Parameters<typeof WsClient.connect>[2]) => {
    const c = await WsClient.connect(base, p, o);
    sockets.push(c);
    return c;
  };
  const pair = () => establishedPair(ctx, makePerson as never);
  const call = (p: Person, conv: string) => p.client.post("/v1/calls", { conversationId: conv });

  describe("the realtime socket", () => {
    it("rejects anonymous, unverified and cross-origin connections", async () => {
      const { a } = await pair();
      await expect(WsClient.connect(base, a, { cookie: null })).rejects.toThrow(/401/);
      await expect(WsClient.connect(base, a, { origin: "https://evil.example" })).rejects.toThrow(
        /403/,
      );
      await expect(WsClient.connect(base, a, { origin: null })).rejects.toThrow(/403/);
      const unverified = await makePerson(ctx, { verify: false });
      await expect(WsClient.connect(base, unverified)).rejects.toThrow(/40[13]/);
    });
    it("delivers new messages live to the other person only", async () => {
      const { a, b, conv } = await pair();
      const x = await makePerson(ctx, { prefs: OPEN });
      const wb = await ws(b);
      const wx = await ws(x);
      await say(a, conv, "live!");
      const ev = await wb.next("message.new");
      expect(ev.message).toMatchObject({ body: "live!", mine: false });
      await wx.expectNone("message.new");
    });
    it("tells both people's screens the moment calling becomes available", async () => {
      const a = await makePerson(ctx, { prefs: OPEN });
      const b = await makePerson(ctx, { prefs: OPEN });
      const conv = await openDirect(a, b);
      const wa = await ws(a);
      await say(a, conv, "hi");
      await wa.expectNone("conversation.updated");
      await say(b, conv, "hello");
      expect((await wa.next("conversation.updated")).conversationId).toBe(conv);
      expect((await a.client.get(`/v1/conversations/${conv}`)).json().conversation.canCall).toBe(
        true,
      );
    });
    it("answers pings, rejects malformed or oversized frames, and survives them", async () => {
      const { a } = await pair();
      const w = await ws(a);
      w.send({ type: "ping" });
      await w.next("pong");
      w.send("{not json");
      expect((await w.next("error")).code).toBe("VALIDATION_ERROR");
      w.send({ type: "call.signal", callId: "nope", data: { kind: "offer", sdp: "x" } });
      expect((await w.next("error")).code).toBe("VALIDATION_ERROR");
      w.send({ type: "ping" });
      await w.next("pong");
      w.send("x".repeat(40 * 1024)); // over the 32 KB frame limit
      expect(await w.waitClosed()).toBe(1009);
    });
    it("caps connections per user, closing the oldest", async () => {
      const { a } = await pair();
      const first = await ws(a);
      for (let i = 0; i < 5; i++) await ws(a);
      expect(await first.waitClosed()).toBe(4008);
      expect(ctx.hub.connectionCount(a.userId)).toBe(5);
    });
  });

  describe("a call between two real clients", () => {
    it("rings, is answered, relays signaling, connects and ends with a duration", async () => {
      const { a, b, conv } = await pair();
      const wa = await ws(a);
      const wb = await ws(b);
      const started = await call(a, conv);
      expect(started.statusCode, started.body).toBe(201);
      const id = started.json().call.id as string;
      const incoming = await wb.next("call.incoming");
      expect(incoming.call).toMatchObject({ id, direction: "incoming", status: "ringing" });
      expect((await a.client.get("/v1/calls/active")).json().call.id).toBe(id);
      expect((await b.client.post(`/v1/calls/${id}/accept`)).statusCode).toBe(200);
      await wa.next("call.accepted");
      // offer → callee, answer → caller, ICE both ways
      wa.send({ type: "call.signal", callId: id, data: { kind: "offer", sdp: "v=0 offer" } });
      expect((await wb.next("call.signal")).data).toEqual({ kind: "offer", sdp: "v=0 offer" });
      wb.send({ type: "call.signal", callId: id, data: { kind: "answer", sdp: "v=0 answer" } });
      expect((await wa.next("call.signal")).data).toEqual({ kind: "answer", sdp: "v=0 answer" });
      wa.send({
        type: "call.signal",
        callId: id,
        data: { kind: "ice", candidate: "candidate:1 1 udp 1 1.2.3.4 5 typ host" },
      });
      expect((await wb.next("call.signal")).data.kind).toBe("ice");
      wa.send({ type: "call.connected", callId: id });
      expect((await wb.next("call.peer")).state).toBe("connected");
      wb.send({ type: "call.reconnecting", callId: id });
      expect((await wa.next("call.peer")).state).toBe("reconnecting");
      await new Promise((r) => setTimeout(r, 1100));
      const ended = await b.client.post(`/v1/calls/${id}/end`);
      expect(ended.json().call).toMatchObject({ status: "ended", endReason: "completed" });
      expect(ended.json().call.durationSeconds).toBeGreaterThanOrEqual(1);
      expect((await wa.next("call.ended")).reason).toBe("completed");
      expect((await a.client.get("/v1/calls/active")).json().call).toBeNull();
      const hist = (await a.client.get("/v1/calls")).json().calls;
      expect(hist[0]).toMatchObject({ id, direction: "outgoing", missed: false });
    });
    it("does not relay signaling from or to anyone outside the call, or after it ended", async () => {
      const { a, b, conv } = await pair();
      const x = await makePerson(ctx, { prefs: OPEN });
      const wb = await ws(b);
      const wx = await ws(x);
      const wa = await ws(a);
      const id = (await call(a, conv)).json().call.id as string;
      await b.client.post(`/v1/calls/${id}/accept`);
      wx.send({ type: "call.signal", callId: id, data: { kind: "offer", sdp: "evil" } });
      expect((await wx.next("error")).code).toBe("NOT_FOUND");
      await wb.expectNone("call.signal");
      expect((await x.client.post(`/v1/calls/${id}/end`)).statusCode).toBe(404);
      expect((await x.client.post(`/v1/calls/${id}/accept`)).statusCode).toBe(404);
      await a.client.post(`/v1/calls/${id}/end`);
      wa.send({ type: "call.signal", callId: id, data: { kind: "offer", sdp: "late" } });
      expect((await wa.next("error")).code).toBe("CONFLICT");
    });
    it("lets only the right person accept, decline or cancel", async () => {
      const { a, b, conv } = await pair();
      const id = (await call(a, conv)).json().call.id as string;
      expect((await a.client.post(`/v1/calls/${id}/accept`)).statusCode).toBe(403);
      expect((await a.client.post(`/v1/calls/${id}/decline`)).statusCode).toBe(403);
      expect((await b.client.post(`/v1/calls/${id}/cancel`)).statusCode).toBe(403);
      expect((await b.client.post(`/v1/calls/${id}/decline`)).json().call.endReason).toBe(
        "declined",
      );
      expect((await b.client.post(`/v1/calls/${id}/accept`)).statusCode).toBe(409);
    });
    it("records declined, cancelled and missed calls; missed is flagged for the callee", async () => {
      const { a, b, conv } = await pair();
      const wb = await ws(b);
      const c1 = (await call(a, conv)).json().call.id as string;
      await wb.next("call.incoming");
      await a.client.post(`/v1/calls/${c1}/cancel`);
      expect((await wb.next("call.ended")).reason).toBe("cancelled");
      const c2 = (await call(a, conv)).json().call.id as string;
      await b.client.post(`/v1/calls/${c2}/decline`);
      const c3 = (await call(a, conv)).json().call.id as string;
      // nobody answers: the ring ran out (timer lost in a crash → lazy sweep)
      await ctx.db.execute(
        sql`update calls set created_at = now() - interval '2 minutes' where id = ${c3}`,
      );
      const hist = (await b.client.get("/v1/calls")).json().calls as {
        id: string;
        endReason: string;
        missed: boolean;
      }[];
      const by = Object.fromEntries(hist.map((h) => [h.id, h]));
      expect(by[c1]).toMatchObject({ endReason: "cancelled", missed: true });
      expect(by[c2]).toMatchObject({ endReason: "declined", missed: false });
      expect(by[c3]).toMatchObject({ endReason: "missed", missed: true });
      expect(
        (await a.client.get("/v1/calls")).json().calls.every((h: { missed: boolean }) => !h.missed),
      ).toBe(true);
    });
    it("limits unanswered calls to the same person", async () => {
      const { a, b, conv } = await pair();
      for (let i = 0; i < 3; i++) {
        const id = (await call(a, conv)).json().call.id as string;
        await a.client.post(`/v1/calls/${id}/cancel`);
      }
      expect((await call(a, conv)).statusCode).toBe(429);
      void b;
    });
  });

  describe("busy and exclusivity", () => {
    it("a person can be in only one call; a busy callee gets a 409 and a 'busy' record", async () => {
      const { a, b, conv } = await pair();
      const c = await makePerson(ctx, { prefs: OPEN });
      const conv2 = await openDirect(c, a);
      await say(c, conv2, "hey");
      await say(a, conv2, "hey back");
      const first = await call(a, conv);
      expect(first.statusCode).toBe(201);
      expect((await call(a, conv2)).statusCode).toBe(409); // caller already in a call
      expect((await call(c, conv2)).statusCode).toBe(409); // callee (a) busy
      const hist = (await c.client.get("/v1/calls")).json().calls;
      expect(hist[0]).toMatchObject({ endReason: "busy" });
      const aHist = (await a.client.get("/v1/calls")).json().calls as {
        endReason: string | null;
        missed: boolean;
      }[];
      expect(aHist.find((h) => h.endReason === "busy")?.missed).toBe(true);
      await b.client.post(`/v1/calls/${first.json().call.id}/decline`);
    });
    it("two simultaneous calls to each other result in exactly one live call", async () => {
      const { a, b, conv } = await pair();
      const [r1, r2] = await Promise.all([call(a, conv), call(b, conv)]);
      expect([r1.statusCode, r2.statusCode].sort()).toEqual([201, 409]);
      const live = await ctx.db.execute<{ n: number }>(
        sql`select count(*)::int n from calls where status <> 'ended' and conversation_id = ${conv}`,
      );
      expect(live.rows[0]?.n).toBe(1);
    });
  });

  describe("who may call", () => {
    it("needs an established conversation", async () => {
      const a = await makePerson(ctx, { prefs: OPEN });
      const b = await makePerson(ctx, { prefs: OPEN });
      const conv = await openDirect(a, b);
      await say(a, conv, "hi");
      expect((await call(a, conv)).statusCode).toBe(403);
      await say(b, conv, "hi!");
      expect((await call(a, conv)).statusCode).toBe(201);
    });
    it("refuses outsiders and blocked people; blocking ends a live call at once", async () => {
      const { a, b, conv } = await pair();
      const x = await makePerson(ctx, { prefs: OPEN });
      expect((await call(x, conv)).statusCode).toBe(404);
      const wb = await ws(b);
      const id = (await call(a, conv)).json().call.id as string;
      await b.client.post(`/v1/calls/${id}/accept`);
      await b.client.post(`/v1/users/${a.username}/block`);
      expect((await wb.next("call.ended")).reason).toBe("failed");
      expect((await call(a, conv)).statusCode).toBe(404);
      expect((await call(b, conv)).statusCode).toBe(404);
    });
  });

  describe("connection failure and recovery", () => {
    it("ends the call as 'network' if the peer's connection stays gone past the grace period", async () => {
      const { a, b, conv } = await pair();
      const wa = await ws(a);
      const wb = await ws(b);
      const id = (await call(a, conv)).json().call.id as string;
      await b.client.post(`/v1/calls/${id}/accept`);
      wb.terminate(); // hard drop, no goodbye
      const ev = await wa.next("call.ended", () => true, 5000);
      expect(ev.reason).toBe("network");
      expect((await a.client.get("/v1/calls")).json().calls[0]).toMatchObject({
        endReason: "network",
      });
    });
    it("keeps the call if the peer reconnects within the grace period", async () => {
      const { a, b, conv } = await pair();
      const wa = await ws(a);
      const wb = await ws(b);
      const id = (await call(a, conv)).json().call.id as string;
      await b.client.post(`/v1/calls/${id}/accept`);
      wb.terminate();
      await new Promise((r) => setTimeout(r, 300));
      const wb2 = await ws(b);
      await new Promise((r) => setTimeout(r, 1500));
      await wa.expectNone("call.ended");
      // the call still works over the new socket
      wa.send({ type: "call.signal", callId: id, data: { kind: "restart" } });
      expect((await wb2.next("call.signal")).data.kind).toBe("restart");
      expect((await b.client.get("/v1/calls/active")).json().call.id).toBe(id);
    });
    it("cancels a ringing call whose caller vanished", async () => {
      const { a, b, conv } = await pair();
      const wa = await ws(a);
      const wb = await ws(b);
      const id = (await call(a, conv)).json().call.id as string;
      await wb.next("call.incoming");
      wa.terminate();
      expect((await wb.next("call.ended", () => true, 5000)).reason).toBe("cancelled");
      void id;
    });
    it("finishes stale calls on restart and re-arms the rest", async () => {
      const { a, b, conv } = await pair();
      const stale = (await call(a, conv)).json().call.id as string;
      await ctx.db.execute(
        sql`update calls set created_at = now() - interval '10 minutes' where id = ${stale}`,
      );
      const svc = createCallService({ ...(ctx as object), log: console } as never, {} as never);
      await svc.recover();
      svc.shutdown();
      const row = await ctx.db.execute<{ status: string; end_reason: string }>(
        sql`select status, end_reason from calls where id = ${stale}`,
      );
      expect(row.rows[0]).toMatchObject({ status: "ended", end_reason: "missed" });
      void b;
    });
  });

  describe("ICE / TURN configuration", () => {
    it("returns no servers by default (honest: same-network only)", async () => {
      const { a } = await pair();
      const r = await a.client.get("/v1/calls/ice-servers");
      expect(r.json().iceServers).toEqual([]);
      expect((await a.client.get("/v1/calls/ice-servers")).statusCode).toBe(200);
    });
    it("hands out short-lived HMAC credentials for a configured TURN server, never the secret", async () => {
      const secret = "s".repeat(32);
      const c2 = await createTestContext({
        STUN_URLS: "stun:stun.example.com:3478",
        TURN_URLS:
          "turn:turn.example.com:3478?transport=udp,turns:turn.example.com:443?transport=tcp",
        TURN_SECRET: secret,
        TURN_TTL_SECONDS: "600",
      });
      try {
        const p = await makePerson(c2);
        const body = (await p.client.get("/v1/calls/ice-servers")).json();
        expect(body.ttl).toBe(600);
        expect(body.iceServers[0]).toEqual({ urls: ["stun:stun.example.com:3478"] });
        const turn = body.iceServers[1];
        expect(turn.urls).toHaveLength(2);
        const [expiry, uid] = turn.username.split(":");
        expect(uid).toBe(p.userId);
        expect(Number(expiry) * 1000).toBeGreaterThan(Date.now());
        expect(Number(expiry) * 1000).toBeLessThanOrEqual(Date.now() + 601_000);
        expect(turn.credential).toBe(
          createHmac("sha1", secret).update(turn.username).digest("base64"),
        );
        expect(JSON.stringify(body)).not.toContain(secret);
        expect(turnCredentials(secret, "u", 60, 0).username).toBe("60:u");
      } finally {
        await c2.close();
      }
    });
    it("refuses a TURN server without a secret at startup", async () => {
      await expect(createTestContext({ TURN_URLS: "turn:t.example.com" })).rejects.toThrow(
        /TURN_SECRET/,
      );
    });
  });
});
