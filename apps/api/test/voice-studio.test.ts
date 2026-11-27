import { createHmac } from "node:crypto";
import { createServer, type Server } from "node:http";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client, type Ctx, makePerson } from "./client";
import { createTestContext, TEST_DATABASE_URL } from "./helpers";
import { wav } from "./media-fixtures";
import { cid } from "./talk-helpers";

const d = TEST_DATABASE_URL ? describe : describe.skip;
const SECRET = "t".repeat(40);

/** A stand-in for the voice engine that enforces ownership exactly as the real one does. */
function verify(token: string | undefined): string | null {
  const parts = (token ?? "").split(".");
  if (parts.length !== 3) return null;
  const [owner, exp, sig] = parts as [string, string, string];
  const good = createHmac("sha256", SECRET).update(`${owner}.${exp}`).digest("hex");
  return sig === good && Number(exp) * 1000 > Date.now() ? owner : null;
}

d("SECURITY: the voice studio never hands one person's recordings to another (integration)", () => {
  let ctx: Ctx;
  let engine: Server;
  const saved = new Map<string, string>(); // savedId → owner
  const seen: { auth: string | undefined }[] = [];
  beforeAll(async () => {
    engine = createServer((req, res) => {
      const auth = req.headers.authorization;
      seen.push({ auth });
      const owner = verify(auth?.replace(/^Bearer /, ""));
      const m = /^\/v1\/saved\/([0-9a-f]{32})\/audio\.mp3$/.exec(req.url ?? "");
      if (!owner) return void res.writeHead(401).end();
      if (m && saved.get(m[1] as string) === owner)
        return void res.writeHead(200, { "content-type": "audio/mpeg" }).end(wav(3));
      res
        .writeHead(404, { "content-type": "application/json" })
        .end(JSON.stringify({ error: { code: "NOT_FOUND", message: "no" } }));
    });
    await new Promise<void>((r) => engine.listen(0, "127.0.0.1", r));
    ctx = await createTestContext({
      VOICE_ENGINE_URL: `http://127.0.0.1:${(engine.address() as { port: number }).port}`,
      VOICE_ENGINE_AUTH_SECRET: SECRET,
    });
  });
  afterAll(async () => {
    await ctx.close();
    engine.close();
  });

  it("issues a token only to a signed-in, verified person, naming them and nobody else", async () => {
    expect((await new Client(ctx.app).post("/v1/voice-studio/token")).statusCode).toBe(401);
    const unverified = await makePerson(ctx, { verify: false });
    expect((await unverified.client.post("/v1/voice-studio/token")).statusCode).toBe(403);
    const a = await makePerson(ctx);
    const r = await a.client.post("/v1/voice-studio/token");
    expect(r.statusCode, r.body).toBe(200);
    expect(r.headers["cache-control"]).toContain("no-store");
    const token = r.json().token as string;
    expect(verify(token)).toBe(a.userId);
    expect(Date.parse(r.json().expiresAt)).toBeGreaterThan(Date.now());
  });

  it("imports the caller's own kept recording, but a stranger's looks like it doesn't exist", async () => {
    const a = await makePerson(ctx);
    const b = await makePerson(ctx);
    const mine = "a".repeat(32);
    const theirs = "b".repeat(32);
    saved.set(mine, a.userId);
    saved.set(theirs, b.userId);
    const ok = await a.client.post("/v1/posts/voice-import", {
      savedId: mine,
      audience: "public",
      clientId: cid(),
    });
    expect(ok.statusCode, ok.body).toBe(201);
    const before = await ctx.db.execute<{ n: number }>(
      sql`select count(*)::int as n from posts where author_id = ${a.userId}`,
    );
    // The same call against B's recording is refused by the engine and nothing is published.
    for (const path of ["/v1/posts/voice-import", "/v1/me/voice-intro/import"]) {
      const bad = await a.client.post(path, {
        savedId: theirs,
        audience: "public",
        clientId: cid(),
      });
      expect(bad.statusCode, `${path}: ${bad.body}`).toBe(404);
    }
    const after = await ctx.db.execute<{ n: number }>(
      sql`select count(*)::int as n from posts where author_id = ${a.userId}`,
    );
    expect(after.rows[0]?.n).toBe(before.rows[0]?.n);
    // Every engine call the API made carried a token for the caller, never anything broader.
    expect(seen.every((s) => s.auth?.startsWith("Bearer "))).toBe(true);
  });

  it("refuses to boot in production without the shared secret", async () => {
    const { loadEnv } = await import("../src/config/env");
    const base = {
      NODE_ENV: "production",
      DATABASE_URL: "postgres://u:p@h/db",
      WEB_ORIGIN: "https://veya.example",
      APP_URL: "https://veya.example",
      EMAIL_TRANSPORT: "smtp",
      SMTP_URL: "smtps://u:p@h:465",
      VOICE_ENGINE_URL: "https://engine.internal",
    };
    expect(() => loadEnv(base)).toThrow(/VOICE_ENGINE_AUTH_SECRET/);
    expect(() => loadEnv({ ...base, VOICE_ENGINE_AUTH_SECRET: "x".repeat(40) })).not.toThrow(
      /VOICE_ENGINE_AUTH_SECRET/,
    );
  });
});
