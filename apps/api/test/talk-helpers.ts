import type { ServerEvent } from "@veya/shared";
import { expect } from "vitest";
import WebSocket from "ws";
import { type Ctx, ORIGIN, type Person } from "./client";

/** Starts the API on a real port (once) so WebSocket clients can connect. */
export async function listen(ctx: Ctx): Promise<string> {
  const addr = await ctx.app.listen({ port: 0, host: "127.0.0.1" });
  return addr.replace("http://", "ws://");
}

export class WsClient {
  readonly events: ServerEvent[] = [];
  closed: { code: number } | null = null;
  private waiters: { match: (e: ServerEvent) => boolean; resolve: (e: ServerEvent) => void }[] = [];
  private constructor(readonly ws: WebSocket) {
    ws.on("message", (raw) => {
      const e = JSON.parse(raw.toString()) as ServerEvent;
      this.events.push(e);
      this.waiters = this.waiters.filter((w) => {
        if (!w.match(e)) return true;
        w.resolve(e);
        return false;
      });
    });
    ws.on("close", (code) => {
      this.closed = { code };
    });
  }
  static async connect(
    base: string,
    p: Person,
    opts: { origin?: string | null; cookie?: string | null } = {},
  ): Promise<WsClient> {
    const headers: Record<string, string> = {};
    const origin = opts.origin === undefined ? ORIGIN : opts.origin;
    if (origin) headers.origin = origin;
    const cookie = opts.cookie === undefined ? p.client.cookie : opts.cookie;
    if (cookie) headers.cookie = cookie;
    const ws = new WebSocket(`${base}/v1/realtime`, { headers });
    const c = new WsClient(ws);
    await new Promise<void>((res, rej) => {
      ws.once("open", () => res());
      ws.once("unexpected-response", (_r, resp) => rej(new Error(`HTTP ${resp.statusCode}`)));
      ws.once("error", (e) => rej(e));
    });
    await c.next("ready");
    return c;
  }
  send(frame: unknown) {
    this.ws.send(typeof frame === "string" ? frame : JSON.stringify(frame));
  }
  /** Resolves with the next (or already received, unconsumed) event of this type. */
  next<T extends ServerEvent["type"]>(
    type: T,
    pred: (e: Extract<ServerEvent, { type: T }>) => boolean = () => true,
    ms = 4000,
  ): Promise<Extract<ServerEvent, { type: T }>> {
    const match = (e: ServerEvent) => e.type === type && pred(e as never);
    const i = this.events.findIndex(match);
    if (i >= 0) return Promise.resolve(this.events.splice(i, 1)[0] as never);
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`timed out waiting for ${type}`)), ms);
      this.waiters.push({
        match,
        resolve: (e) => {
          clearTimeout(t);
          this.events.splice(this.events.indexOf(e), 1);
          resolve(e as never);
        },
      });
    });
  }
  async expectNone(type: ServerEvent["type"], ms = 300) {
    await new Promise((r) => setTimeout(r, ms));
    expect(this.events.filter((e) => e.type === type)).toEqual([]);
  }
  close() {
    this.ws.close();
  }
  terminate() {
    this.ws.terminate();
  }
  waitClosed(ms = 3000): Promise<number> {
    if (this.closed) return Promise.resolve(this.closed.code);
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("socket did not close")), ms);
      this.ws.once("close", (code) => {
        clearTimeout(t);
        resolve(code);
      });
    });
  }
}

export const cid = () => crypto.randomUUID();

/** Opens a direct conversation from `a` to `b` (b must accept messages) and returns its id. */
export async function openDirect(a: Person, b: Person): Promise<string> {
  const r = await a.client.post("/v1/conversations", { username: b.username });
  expect(r.statusCode, r.body).toBe(200);
  return r.json().conversation.id as string;
}

export async function say(p: Person, convId: string, body: string, clientId = cid()) {
  return p.client.post(`/v1/conversations/${convId}/messages`, { body, clientId });
}

/** Two people who can message and call each other: `b` accepts anyone, and both have written. */
export async function establishedPair(
  ctx: Ctx,
  makePerson: (ctx: Ctx, o?: Record<string, unknown>) => Promise<Person>,
) {
  const a = await makePerson(ctx, { prefs: { whoCanMessage: "everyone" } });
  const b = await makePerson(ctx, { prefs: { whoCanMessage: "everyone" } });
  const conv = await openDirect(a, b);
  expect((await say(a, conv, "hi")).statusCode).toBe(201);
  expect((await say(b, conv, "hello")).statusCode).toBe(201);
  return { a, b, conv };
}
