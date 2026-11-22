import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { PostDto } from "@veya/shared";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { purgeAccounts } from "../src/modules/auth/purge";
import { maintainExpress } from "../src/modules/express/maintenance";
import { Client, type Ctx, makePerson, type Person } from "./client";
import { createTestContext, TEST_DATABASE_URL } from "./helpers";
import { jpegWithGps, video, wav, webmNoDuration } from "./media-fixtures";
import { cid } from "./talk-helpers";

const d = TEST_DATABASE_URL ? describe : describe.skip;
type Audience = "public" | "followers" | "private";

d("EXPRESS: publishing, media and replies (integration)", () => {
  let ctx: Ctx;
  let engine: Server;
  const engineAudio: { buf: Buffer } = { buf: Buffer.alloc(0) };
  const anon = () => new Client(ctx.app);

  beforeAll(async () => {
    engineAudio.buf = wav(3);
    engine = createServer((req, res) => {
      if (/^\/v1\/saved\/[0-9a-f]{32}\/audio\.mp3$/.test(req.url ?? ""))
        res.writeHead(200, { "content-type": "audio/mpeg" }).end(engineAudio.buf);
      else res.writeHead(404).end();
    });
    await new Promise<void>((r) => engine.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(engine.address() as { port: number }).port}`;
    ctx = await createTestContext({ VOICE_ENGINE_URL: url });
  });
  afterAll(async () => {
    await ctx.close();
    engine.close();
  });

  const text = async (p: Person, body: string, audience: Audience = "public", extra = {}) => {
    const r = await p.client.post("/v1/posts", { body, audience, clientId: cid(), ...extra });
    expect(r.statusCode, r.body).toBe(201);
    return r.json().post as PostDto;
  };
  const q = (o: Record<string, string>) => new URLSearchParams(o).toString();
  const voice = (
    p: Person,
    buf: Buffer,
    audience: Audience = "public",
    caption = "",
    clientId = cid(),
  ) =>
    p.client.upload(
      "POST",
      `/v1/posts/voice?${q({ clientId, audience, caption })}`,
      buf,
      "v.wav",
      "audio/wav",
    );
  const vid = (
    p: Person,
    buf: Buffer,
    audience: Audience = "public",
    clientId = cid(),
    caption = "",
  ) =>
    p.client.upload(
      "POST",
      `/v1/posts/video?${q({ clientId, audience, caption })}`,
      buf,
      "v.mp4",
      "video/mp4",
    );
  const feed = async (c: Client, qs: Record<string, string> = {}) =>
    (await c.get(`/v1/posts?${q({ scope: "latest", ...qs })}`)).json() as {
      posts: PostDto[];
      nextCursor: string | null;
    };
  const ids = (posts: PostDto[]) => posts.map((p) => p.id);
  const waitDone = async () => ctx.app.express.idle();
  const mediaKeys = async (postId: string) =>
    [...ctx.storage.files.keys()].filter((k) => k.startsWith(`posts/${postId}/`));

  describe("text posts and drafts", () => {
    it("publishes, validates, and is idempotent per clientId", async () => {
      const a = await makePerson(ctx);
      const clientId = cid();
      const one = await a.client.post("/v1/posts", {
        body: "  Hello world  ",
        audience: "public",
        clientId,
      });
      const two = await a.client.post("/v1/posts", {
        body: "Hello world",
        audience: "public",
        clientId,
      });
      expect(one.statusCode).toBe(201);
      expect(two.json().post.id).toBe(one.json().post.id);
      expect(one.json().post).toMatchObject({
        kind: "text",
        body: "Hello world",
        status: "published",
        mine: true,
        audience: "public",
      });
      for (const bad of ["", "   ", "x".repeat(1001)])
        expect(
          (await a.client.post("/v1/posts", { body: bad, audience: "public", clientId: cid() }))
            .statusCode,
        ).toBe(400);
      expect(
        (await a.client.post("/v1/posts", { body: "hi", audience: "everyone", clientId: cid() }))
          .statusCode,
      ).toBe(400);
      expect(
        (
          await a.client.post("/v1/posts", {
            body: "hi",
            audience: "public",
            clientId: cid(),
            extra: 1,
          })
        ).statusCode,
      ).toBe(400);
    });

    it("needs a signed-in, verified account", async () => {
      const body = { body: "hi", audience: "public", clientId: cid() };
      expect((await anon().post("/v1/posts", body)).statusCode).toBe(401);
      const u = await makePerson(ctx, { verify: false });
      expect((await u.client.post("/v1/posts", body)).statusCode).toBe(403);
    });

    it("keeps drafts private to the author until published", async () => {
      const a = await makePerson(ctx);
      const b = await makePerson(ctx);
      const draft = await text(a, "work in progress", "public", { draft: true });
      expect(draft.status).toBe("draft");
      expect(draft.publishedAt).toBeNull();
      expect((await b.client.get(`/v1/posts/${draft.id}`)).statusCode).toBe(404);
      expect((await anon().get(`/v1/posts/${draft.id}`)).statusCode).toBe(404);
      expect(ids((await feed(a.client, { scope: "latest" })).posts)).not.toContain(draft.id);
      expect(ids((await feed(a.client, { scope: "mine" })).posts)).toContain(draft.id);
      expect((await b.client.post(`/v1/posts/${draft.id}/publish`)).statusCode).toBe(404);
      const pub = await a.client.post(`/v1/posts/${draft.id}/publish`);
      expect(pub.json().post.status).toBe("published");
      expect(ids((await feed(b.client)).posts)).toContain(draft.id);
      expect((await a.client.post(`/v1/posts/${draft.id}/publish`)).statusCode).toBe(200); // idempotent
    });

    it("edits only your own post and marks it edited", async () => {
      const a = await makePerson(ctx);
      const b = await makePerson(ctx);
      const p = await text(a, "first");
      expect(p.editedAt).toBeNull();
      const e = await a.client.patch(`/v1/posts/${p.id}`, { body: "second" });
      expect(e.json().post).toMatchObject({ body: "second" });
      expect(e.json().post.editedAt).not.toBeNull();
      expect((await b.client.patch(`/v1/posts/${p.id}`, { body: "hijack" })).statusCode).toBe(404);
      expect((await a.client.patch(`/v1/posts/${p.id}`, { body: " " })).statusCode).toBe(400);
      expect((await a.client.patch(`/v1/posts/${p.id}`, {})).statusCode).toBe(400);
      expect(
        (await a.client.patch(`/v1/posts/${p.id}`, { audience: "private" })).json().post.audience,
      ).toBe("private");
    });

    it("deletes only your own post", async () => {
      const a = await makePerson(ctx);
      const b = await makePerson(ctx);
      const p = await text(a, "to delete");
      expect((await b.client.del(`/v1/posts/${p.id}`)).statusCode).toBe(404);
      expect((await anon().del(`/v1/posts/${p.id}`)).statusCode).toBe(401);
      expect((await a.client.del(`/v1/posts/${p.id}`)).statusCode).toBe(204);
      expect((await a.client.get(`/v1/posts/${p.id}`)).statusCode).toBe(404);
      expect((await a.client.del(`/v1/posts/${p.id}`)).statusCode).toBe(404);
    });

    it("attaches one photo, strips its metadata, replaces and removes it with the post", async () => {
      const a = await makePerson(ctx);
      const p = await text(a, "with a photo");
      const up = await a.client.upload(
        "POST",
        `/v1/posts/${p.id}/image`,
        await jpegWithGps(),
        "p.jpg",
        "image/jpeg",
      );
      expect(up.statusCode, up.body).toBe(200);
      const first = (await mediaKeys(p.id))[0] as string;
      expect(first).toMatch(/\.webp$/);
      const stored = ctx.storage.files.get(first) as Buffer;
      expect(stored.includes(Buffer.from("secret-owner"))).toBe(false);
      expect(stored.includes(Buffer.from("Exif"))).toBe(false);
      const img = await anon().get(up.json().post.image.url);
      expect(img.statusCode).toBe(200);
      expect(img.headers["content-type"]).toBe("image/webp");
      // replacing deletes the old file
      await a.client.upload(
        "POST",
        `/v1/posts/${p.id}/image`,
        await jpegWithGps(),
        "p.jpg",
        "image/jpeg",
      );
      expect(await mediaKeys(p.id)).toHaveLength(1);
      expect(ctx.storage.files.has(first)).toBe(false);
      // not an image
      expect(
        (
          await a.client.upload(
            "POST",
            `/v1/posts/${p.id}/image`,
            Buffer.from("<svg/>"),
            "x.svg",
            "image/svg+xml",
          )
        ).statusCode,
      ).toBe(400);
      const b = await makePerson(ctx);
      expect(
        (
          await b.client.upload(
            "POST",
            `/v1/posts/${p.id}/image`,
            await jpegWithGps(),
            "p.jpg",
            "image/jpeg",
          )
        ).statusCode,
      ).toBe(404);
      expect((await a.client.del(`/v1/posts/${p.id}`)).statusCode).toBe(204);
      expect(await mediaKeys(p.id)).toHaveLength(0);
    });
  });

  describe("who can see a post (access matrix)", () => {
    // Rows: author profile visibility × post audience. Columns: viewers with every relationship.
    const profiles = ["public", "members", "followers"] as const;
    const audiences: Audience[] = ["public", "followers", "private"];
    type V =
      | "author"
      | "anonymous"
      | "stranger"
      | "follower"
      | "blockedByAuthor"
      | "blockedByViewer"
      | "pendingFollower";
    const expected = (pv: (typeof profiles)[number], au: Audience, v: V): boolean => {
      if (v === "author") return true;
      if (v === "blockedByAuthor" || v === "blockedByViewer" || au === "private") return false;
      if (au === "followers") return v === "follower";
      // public audience: the profile visibility decides
      if (pv === "public") return true;
      if (pv === "members") return v !== "anonymous";
      return v === "follower";
    };

    for (const pv of profiles) {
      it(`profile "${pv}": single post, media and feeds agree with the rule`, async () => {
        const author = await makePerson(ctx, { prefs: { profileVisibility: pv } });
        const viewers: Record<V, Client> = {
          author: author.client,
          anonymous: anon(),
          stranger: (await makePerson(ctx)).client,
          follower: (await makePerson(ctx)).client,
          blockedByAuthor: (await makePerson(ctx)).client,
          blockedByViewer: (await makePerson(ctx)).client,
          pendingFollower: (await makePerson(ctx)).client,
        };
        // build relationships (usernames come from fresh people; recreate with handles)
        const named = async () => {
          const p = await makePerson(ctx);
          return p;
        };
        const follower = await named();
        const blockedByAuthor = await named();
        const blockedByViewer = await named();
        const pending = await named();
        viewers.follower = follower.client;
        viewers.blockedByAuthor = blockedByAuthor.client;
        viewers.blockedByViewer = blockedByViewer.client;
        viewers.pendingFollower = pending.client;
        expect(
          (await follower.client.post(`/v1/users/${author.username}/follow`)).statusCode,
        ).toBeLessThan(300);
        if (pv === "followers") {
          expect(
            (await author.client.post(`/v1/me/follow-requests/${follower.username}/accept`))
              .statusCode,
          ).toBeLessThan(300);
          expect(
            (await pending.client.post(`/v1/users/${author.username}/follow`)).statusCode,
          ).toBeLessThan(300); // stays pending
        } else {
          // a "pending" follower only exists for follower-approval profiles; elsewhere they are just a follower
          await pending.client.post(`/v1/users/${author.username}/follow`);
        }
        expect(
          (await author.client.post(`/v1/users/${blockedByAuthor.username}/block`)).statusCode,
        ).toBeLessThan(300);
        expect(
          (await blockedByViewer.client.post(`/v1/users/${author.username}/block`)).statusCode,
        ).toBeLessThan(300);

        for (const au of audiences) {
          const post = await text(author, `matrix ${pv}/${au}`, au);
          const v = await voice(author, wav(2), au);
          const voicePost = v.json().post as PostDto;
          for (const [who, client] of Object.entries(viewers) as [V, Client][]) {
            // a pending follower of a follower-approval profile has no access; elsewhere they follow
            const want =
              who === "pendingFollower" && pv !== "followers"
                ? expected(pv, au, "follower")
                : who === "pendingFollower"
                  ? expected(pv, au, "stranger")
                  : expected(pv, au, who);
            const label = `${pv}/${au}/${who}`;
            expect((await client.get(`/v1/posts/${post.id}`)).statusCode, `text ${label}`).toBe(
              want ? 200 : 404,
            );
            expect(
              (await client.get(`/v1/posts/${voicePost.id}/audio`)).statusCode,
              `audio ${label}`,
            ).toBe(want ? 200 : 404);
            const inUser = ids(
              (await feed(client, { scope: "user", username: author.username })).posts,
            );
            expect(inUser.includes(post.id), `user feed ${label}`).toBe(want);
            const inLatest = ids((await feed(client)).posts);
            expect(inLatest.includes(post.id), `latest ${label}`).toBe(want && au === "public");
          }
          // hidden things are indistinguishable from missing ones
          const missing = await viewers.stranger.get(`/v1/posts/${crypto.randomUUID()}`);
          const hidden = await viewers.blockedByAuthor.get(`/v1/posts/${post.id}`);
          expect(hidden.statusCode).toBe(missing.statusCode);
          expect(hidden.json().error?.code).toBe(missing.json().error?.code);
        }
      }, 60_000);
    }

    it("hides everything from a suspended or deleted author", async () => {
      const a = await makePerson(ctx);
      const p = await text(a, "going away");
      await ctx.db.execute(
        sql`update users set status = 'pending_deletion' where id = ${a.userId}`,
      );
      expect((await anon().get(`/v1/posts/${p.id}`)).statusCode).toBe(404);
      expect(ids((await feed(anon())).posts)).not.toContain(p.id);
    });

    it("hides posts from authors who have not finished onboarding", async () => {
      const a = await makePerson(ctx);
      const p = await text(a, "visible");
      await ctx.db.execute(
        sql`update profiles set onboarding_completed_at = null where user_id = ${a.userId}`,
      );
      expect((await anon().get(`/v1/posts/${p.id}`)).statusCode).toBe(404);
    });

    it("the following feed shows people you follow, with public and followers posts only", async () => {
      const me = await makePerson(ctx);
      const a = await makePerson(ctx);
      const other = await makePerson(ctx);
      await me.client.post(`/v1/users/${a.username}/follow`);
      const pub = await text(a, "pub");
      const fol = await text(a, "fol", "followers");
      const priv = await text(a, "priv", "private");
      const stranger = await text(other, "not followed");
      const got = ids((await feed(me.client, { scope: "following" })).posts);
      expect(got).toContain(pub.id);
      expect(got).toContain(fol.id);
      expect(got).not.toContain(priv.id);
      expect(got).not.toContain(stranger.id);
      expect((await anon().get("/v1/posts?scope=following")).statusCode).toBe(401);
      expect((await anon().get("/v1/posts?scope=mine")).statusCode).toBe(401);
    });

    it("blocking removes the person's posts from feeds and threads, both ways", async () => {
      const a = await makePerson(ctx);
      const b = await makePerson(ctx);
      const p = await text(a, "before block");
      expect(ids((await feed(b.client)).posts)).toContain(p.id);
      await b.client.post(`/v1/users/${a.username}/block`);
      expect(ids((await feed(b.client)).posts)).not.toContain(p.id);
      expect((await b.client.get(`/v1/posts/${p.id}`)).statusCode).toBe(404);
      const mine = await text(b, "b's post");
      expect((await a.client.get(`/v1/posts/${mine.id}`)).statusCode).toBe(404);
    });
  });

  describe("pagination", () => {
    it("walks a feed without gaps or duplicates", async () => {
      const a = await makePerson(ctx);
      const made: string[] = [];
      for (let i = 0; i < 7; i++) made.push((await text(a, `post ${i}`)).id);
      const seen: string[] = [];
      let cursor: string | null = null;
      for (let guard = 0; guard < 10; guard++) {
        const page = await feed(a.client, {
          scope: "user",
          username: a.username,
          limit: "3",
          ...(cursor ? { cursor } : {}),
        });
        seen.push(...ids(page.posts));
        cursor = page.nextCursor;
        if (!cursor) break;
      }
      expect(seen).toEqual([...made].reverse());
      expect((await a.client.get("/v1/posts?scope=latest&cursor=garbage")).statusCode).toBe(400);
      expect((await a.client.get("/v1/posts?scope=latest&limit=500")).statusCode).toBe(400);
      expect((await a.client.get("/v1/posts?scope=user")).statusCode).toBe(400);
      expect(await feed(a.client, { scope: "user", username: "nobody_here" })).toEqual({
        posts: [],
        nextCursor: null,
      });
    });
  });

  describe("voice posts", () => {
    it("publishes natural speech and labels it natural", async () => {
      const a = await makePerson(ctx);
      const clientId = cid();
      const r = await voice(a, wav(3), "public", "my caption", clientId);
      expect(r.statusCode, r.body).toBe(201);
      const p = r.json().post as PostDto;
      expect(p).toMatchObject({ kind: "voice", body: "my caption", status: "published" });
      expect(p.voice).toMatchObject({ kind: "natural" });
      expect(p.voice?.seconds).toBeGreaterThanOrEqual(2);
      const again = await voice(a, wav(3), "public", "my caption", clientId);
      expect(again.json().post.id).toBe(p.id);
      expect(await mediaKeys(p.id)).toHaveLength(1);
      const audio = await anon().get(p.voice?.url as string);
      expect(audio.statusCode).toBe(200);
      expect(audio.headers["content-type"]).toBe("audio/mpeg");
      expect(audio.headers["x-content-type-options"]).toBe("nosniff");
      expect(audio.headers["cache-control"]).toBe("private, max-age=300");
    });

    it("accepts a browser recording whose header has no duration, and still enforces the length limit", async () => {
      const a = await makePerson(ctx);
      const ok = await a.client.upload(
        "POST",
        `/v1/posts/voice?${q({ clientId: cid(), audience: "public" })}`,
        webmNoDuration(4),
        "r.webm",
        "audio/webm",
      );
      expect(ok.statusCode, ok.body).toBe(201);
      expect(ok.json().post.voice.seconds).toBeGreaterThanOrEqual(3);
      expect(ok.json().post.voice.seconds).toBeLessThanOrEqual(5);
      const long = await a.client.upload(
        "POST",
        `/v1/posts/${ok.json().post.id}/replies/voice?${q({ clientId: cid() })}`,
        webmNoDuration(65),
        "r.webm",
        "audio/webm",
      );
      expect(long.statusCode).toBe(400);
      expect(long.json().error.message).toMatch(/under 60 seconds/);
    });

    it("rejects bad uploads", async () => {
      const a = await makePerson(ctx);
      expect((await voice(a, wav(183))).statusCode).toBe(400);
      expect((await voice(a, Buffer.from("this is not audio at all, just text"))).statusCode).toBe(
        400,
      );
      expect((await voice(a, Buffer.alloc(0))).statusCode).toBe(400);
      expect((await voice(a, wav(2), "public", "c".repeat(301))).statusCode).toBe(400);
      expect((await voice(a, wav(2), "nobody" as never)).statusCode).toBe(400);
      expect(
        (
          await anon().upload(
            "POST",
            `/v1/posts/voice?${q({ clientId: cid(), audience: "public" })}`,
            wav(2),
          )
        ).statusCode,
      ).toBe(401);
    });

    it("imports a kept musical result (only the processed result is fetched)", async () => {
      const a = await makePerson(ctx);
      const savedId = "a".repeat(32);
      const r = await a.client.post("/v1/posts/voice-import", {
        savedId,
        clientId: cid(),
        audience: "public",
        caption: "sung",
      });
      expect(r.statusCode, r.body).toBe(201);
      expect(r.json().post.voice.kind).toBe("musical");
      expect(
        (
          await a.client.post("/v1/posts/voice-import", {
            savedId: "bad",
            clientId: cid(),
            audience: "public",
          })
        ).statusCode,
      ).toBe(400);
      expect(
        (
          await a.client.post("/v1/posts/voice-import", {
            savedId: "b".repeat(32).replace(/b/g, "c"),
            clientId: cid(),
            audience: "public",
          })
        ).statusCode,
      ).toBe(201);
    });

    it("reports a missing or unreachable voice studio honestly", async () => {
      const off = await createTestContext({});
      try {
        const a = await makePerson(off);
        const r = await a.client.post("/v1/posts/voice-import", {
          savedId: "d".repeat(32),
          clientId: cid(),
          audience: "public",
        });
        expect(r.statusCode).toBe(503);
      } finally {
        await off.close();
      }
    });

    it("never serves a private voice post to anyone else and never caches it", async () => {
      const a = await makePerson(ctx);
      const b = await makePerson(ctx);
      const p = (await voice(a, wav(2), "private")).json().post as PostDto;
      expect((await b.client.get(p.voice?.url as string)).statusCode).toBe(404);
      const own = await a.client.get(p.voice?.url as string);
      expect(own.statusCode).toBe(200);
      expect(own.headers["cache-control"]).toBe("private, no-store");
      const range = await a.client.req("GET", p.voice?.url as string, {
        headers: { range: "bytes=0-99" },
      });
      expect(range.statusCode).toBe(206);
      expect(range.rawPayload.length).toBe(100);
      expect(
        (
          await a.client.req("GET", p.voice?.url as string, {
            headers: { range: "bytes=999999999-" },
          })
        ).statusCode,
      ).toBe(416);
    });

    it("deleting the post deletes the recording", async () => {
      const a = await makePerson(ctx);
      const p = (await voice(a, wav(2))).json().post as PostDto;
      expect(await mediaKeys(p.id)).toHaveLength(1);
      expect((await a.client.del(`/v1/posts/${p.id}`)).statusCode).toBe(204);
      expect(await mediaKeys(p.id)).toHaveLength(0);
      expect((await anon().get(p.voice?.url as string)).statusCode).toBe(404);
    });

    it("lets the author change the caption and audience of a voice post", async () => {
      const a = await makePerson(ctx);
      const p = (await voice(a, wav(2), "public", "old")).json().post as PostDto;
      const e = await a.client.patch(`/v1/posts/${p.id}`, {
        body: "new caption",
        audience: "followers",
      });
      expect(e.json().post).toMatchObject({ body: "new caption", audience: "followers" });
      expect((await a.client.patch(`/v1/posts/${p.id}`, { body: "" })).json().post.body).toBeNull();
    });
  });

  describe("video posts", () => {
    it("validates, transcodes to a web-friendly MP4, makes a poster and publishes", async () => {
      const a = await makePerson(ctx);
      const r = await vid(a, video({ size: "1920x1080", gps: true }), "public", cid(), "my clip");
      expect(r.statusCode, r.body).toBe(202);
      const queued = r.json().post as PostDto;
      expect(queued).toMatchObject({
        kind: "video",
        status: "processing",
        body: "my clip",
        video: null,
      });
      // not visible to anyone else while processing
      expect((await anon().get(`/v1/posts/${queued.id}`)).statusCode).toBe(404);
      expect(ids((await feed(anon())).posts)).not.toContain(queued.id);
      await waitDone();
      const p = (await a.client.get(`/v1/posts/${queued.id}`)).json().post as PostDto;
      expect(p.status).toBe("published");
      expect(p.video).toMatchObject({ width: 1280, height: 720 });
      expect(p.video?.seconds).toBeGreaterThanOrEqual(1);
      const keys = await mediaKeys(p.id);
      expect(keys.map((k) => k.split(".").pop()).sort()).toEqual(["mp4", "webp"]);
      // metadata (including the GPS tag) is gone
      const mp4 = ctx.storage.files.get(keys.find((k) => k.endsWith(".mp4")) as string) as Buffer;
      const tmp = `/tmp/veya-check-${process.pid}-${Date.now()}.mp4`;
      writeFileSync(tmp, mp4);
      const info = JSON.parse(
        execFileSync("ffprobe", [
          "-v",
          "error",
          "-show_format",
          "-show_streams",
          "-of",
          "json",
          tmp,
        ]).toString(),
      );
      expect(JSON.stringify(info.format.tags ?? {})).not.toMatch(/secret-title|1\.2833/);
      expect(info.streams.map((s: { codec_name: string }) => s.codec_name).sort()).toEqual([
        "aac",
        "h264",
      ]);
      expect(
        info.streams.find((s: { codec_name: string }) => s.codec_name === "h264").profile,
      ).toBe("Main");
      // faststart: moov before mdat
      expect(mp4.indexOf("moov")).toBeLessThan(mp4.indexOf("mdat"));
      // playback: full, ranged, poster
      const full = await anon().get(p.video?.url as string);
      expect(full.statusCode).toBe(200);
      expect(full.headers["content-type"]).toBe("video/mp4");
      expect(full.rawPayload.length).toBe(mp4.length);
      const part = await anon().req("GET", p.video?.url as string, {
        headers: { range: "bytes=0-1023" },
      });
      expect(part.statusCode).toBe(206);
      expect(part.headers["content-range"]).toBe(`bytes 0-1023/${mp4.length}`);
      const poster = await anon().get(p.video?.thumbUrl as string);
      expect(poster.headers["content-type"]).toBe("image/webp");
      expect(ids((await feed(anon())).posts)).toContain(p.id);
    }, 60_000);

    it("accepts WebM (what browsers record) and portrait video", async () => {
      const a = await makePerson(ctx);
      const r = await a.client.upload(
        "POST",
        `/v1/posts/video?${q({ clientId: cid(), audience: "public" })}`,
        video({ container: "webm", size: "360x640" }),
        "v.webm",
        "video/webm",
      );
      expect(r.statusCode, r.body).toBe(202);
      await waitDone();
      const p = (await a.client.get(`/v1/posts/${r.json().post.id}`)).json().post as PostDto;
      expect(p.status).toBe("published");
      expect(p.video?.height).toBeGreaterThan(p.video?.width ?? 0);
    }, 60_000);

    it("accepts a video with no audio track", async () => {
      const a = await makePerson(ctx);
      const r = await vid(a, video({ audio: false }));
      expect(r.statusCode).toBe(202);
      await waitDone();
      expect(
        ((await a.client.get(`/v1/posts/${r.json().post.id}`)).json().post as PostDto).status,
      ).toBe("published");
    }, 60_000);

    it("rejects files that are not acceptable videos", async () => {
      const a = await makePerson(ctx);
      const rejects = async (buf: Buffer, label: string) => {
        const r = await vid(a, buf);
        expect(r.statusCode, label).toBe(400);
        expect(
          (await feed(a.client, { scope: "mine" })).posts.filter(
            (p) => p.kind === "video" && p.status !== "published",
          ),
        ).toEqual([]);
      };
      await rejects(Buffer.from("just some text pretending to be a movie file ".repeat(5)), "text");
      await rejects(await jpegWithGps(), "image");
      await rejects(wav(3), "audio");
      await rejects(video({ seconds: 63, size: "160x120" }), "too long");
      await rejects(video({ size: "4400x200" }), "too wide");
      expect((await vid(a, Buffer.alloc(0))).statusCode).toBe(400);
      expect(
        (
          await anon().upload(
            "POST",
            `/v1/posts/video?${q({ clientId: cid(), audience: "public" })}`,
            video(),
          )
        ).statusCode,
      ).toBe(401);
    }, 90_000);

    it("recovers from a failed processing run when the same upload is retried", async () => {
      const a = await makePerson(ctx);
      const original = ctx.storage.put.bind(ctx.storage);
      let failOnce = true;
      ctx.storage.put = async (k, v) => {
        if (failOnce && k.startsWith("posts/")) {
          failOnce = false;
          throw new Error("disk full");
        }
        return original(k, v);
      };
      const clientId = cid();
      const buf = video();
      try {
        const first = await vid(a, buf, "public", clientId);
        expect(first.statusCode).toBe(202);
        await waitDone();
        const failed = (await a.client.get(`/v1/posts/${first.json().post.id}`)).json()
          .post as PostDto;
        expect(failed.status).toBe("failed");
        expect(failed.failure).toMatch(/try again/i);
        expect(failed.failure).not.toMatch(/disk full/); // internals are not leaked
        expect(await mediaKeys(failed.id)).toHaveLength(0);
        // the failure is visible only to its author, and never in public feeds
        expect((await anon().get(`/v1/posts/${failed.id}`)).statusCode).toBe(404);
        // retry: same clientId, same file
        const retry = await vid(a, buf, "public", clientId);
        expect(retry.statusCode).toBe(202);
        await waitDone();
        const ok = (await a.client.get(`/v1/posts/${retry.json().post.id}`)).json().post as PostDto;
        expect(ok.status).toBe("published");
        const mine = (await feed(a.client, { scope: "mine" })).posts.filter(
          (p) => p.kind === "video",
        );
        expect(mine).toHaveLength(1);
      } finally {
        ctx.storage.put = original;
      }
    }, 60_000);

    it("a repeated upload while one is processing returns the same post", async () => {
      const a = await makePerson(ctx);
      const clientId = cid();
      const buf = video({ seconds: 4 });
      const [x, y] = await Promise.all([
        vid(a, buf, "public", clientId),
        vid(a, buf, "public", clientId),
      ]);
      expect(x.json().post.id).toBe(y.json().post.id);
      await waitDone();
      expect(
        (await feed(a.client, { scope: "mine" })).posts.filter((p) => p.kind === "video"),
      ).toHaveLength(1);
    }, 60_000);

    it("deleting a video while it is processing leaves no files behind", async () => {
      const a = await makePerson(ctx);
      const r = await vid(a, video({ seconds: 5, size: "640x480" }));
      const id = r.json().post.id as string;
      expect((await a.client.del(`/v1/posts/${id}`)).statusCode).toBe(204);
      await waitDone();
      expect(await mediaKeys(id)).toHaveLength(0);
      expect((await a.client.get(`/v1/posts/${id}`)).statusCode).toBe(404);
    }, 60_000);

    it("marks videos interrupted by a restart as failed, and sweeps stale ones", async () => {
      const a = await makePerson(ctx);
      const id = crypto.randomUUID();
      await ctx.db.execute(
        sql`insert into posts (id, author_id, kind, audience, status) values (${id}, ${a.userId}, 'video', 'public', 'processing')`,
      );
      expect(await ctx.app.express.recover()).toBeGreaterThanOrEqual(1);
      expect(((await a.client.get(`/v1/posts/${id}`)).json().post as PostDto).status).toBe(
        "failed",
      );
      await ctx.db.execute(
        sql`update posts set updated_at = now() - interval '2 days' where id = ${id}`,
      );
      expect((await maintainExpress(ctx)).stuckRemoved).toBeGreaterThanOrEqual(1);
      expect((await a.client.get(`/v1/posts/${id}`)).statusCode).toBe(404);
    });

    it("refuses new uploads (503) instead of queueing without limit", async () => {
      const tight = await createTestContext({ VIDEO_CONCURRENCY: "1", VIDEO_QUEUE_MAX: "0" });
      try {
        const a = await makePerson(tight);
        const buf = video({ seconds: 8, size: "640x480" });
        const send = () => vid(a, buf, "public", cid());
        const results = await Promise.all([send(), send(), send()]);
        const codes = results.map((r) => r.statusCode).sort();
        expect(codes).toContain(202);
        expect(codes).toContain(503);
        expect((await feed(a.client, { scope: "mine" })).posts.length).toBe(
          codes.filter((c) => c === 202).length,
        );
        await tight.app.express.idle();
      } finally {
        await tight.close();
      }
    }, 90_000);
  });

  describe("replies", () => {
    it("builds a continuous thread of text, natural voice and musical replies", async () => {
      const a = await makePerson(ctx);
      const b = await makePerson(ctx);
      const root = await text(a, "what's your favourite city?");
      const t = await b.client.post(`/v1/posts/${root.id}/replies`, {
        body: "Lisbon!",
        clientId: cid(),
      });
      expect(t.statusCode, t.body).toBe(201);
      const vclient = cid();
      const v = await b.client.upload(
        "POST",
        `/v1/posts/${root.id}/replies/voice?${q({ clientId: vclient })}`,
        wav(3),
        "r.wav",
        "audio/wav",
      );
      expect(v.statusCode, v.body).toBe(201);
      expect(v.json().reply.voice.kind).toBe("natural");
      const m = await a.client.post(`/v1/posts/${root.id}/replies/voice-import`, {
        savedId: "e".repeat(32),
        clientId: cid(),
      });
      expect(m.statusCode, m.body).toBe(201);
      expect(m.json().reply.voice.kind).toBe("musical");
      // idempotent
      expect(
        (
          await b.client.upload(
            "POST",
            `/v1/posts/${root.id}/replies/voice?${q({ clientId: vclient })}`,
            wav(3),
          )
        ).json().reply.id,
      ).toBe(v.json().reply.id);
      // a reply to a reply lands in the same thread
      const nested = await a.client.post(`/v1/posts/${t.json().reply.id}/replies`, {
        body: "Great choice",
        clientId: cid(),
      });
      expect(nested.json().reply.parentId).toBe(root.id);
      const thread = (await anon().get(`/v1/posts/${root.id}/replies`)).json();
      expect(thread.replies.map((r: PostDto) => r.kind)).toEqual([
        "text",
        "voice",
        "voice",
        "text",
      ]);
      expect(thread.replies.every((r: PostDto) => r.audience === null)).toBe(true);
      expect((await anon().get(`/v1/posts/${root.id}`)).json().post.replyCount).toBe(4);
      // asking for the thread via a reply id returns the same thread
      expect(
        (await anon().get(`/v1/posts/${t.json().reply.id}/replies`)).json().replies,
      ).toHaveLength(4);
      // reply media is served under the post's access rules
      expect((await anon().get(v.json().reply.voice.url)).statusCode).toBe(200);
      // paging in conversation order
      const p1 = (await anon().get(`/v1/posts/${root.id}/replies?limit=3`)).json();
      expect(p1.replies).toHaveLength(3);
      const p2 = (
        await anon().get(`/v1/posts/${root.id}/replies?limit=3&cursor=${p1.nextCursor}`)
      ).json();
      expect([...p1.replies, ...p2.replies].map((r: PostDto) => r.id)).toEqual(
        thread.replies.map((r: PostDto) => r.id),
      );
      expect(p2.nextCursor).toBeNull();
    });

    it("requires access to the post, a signed-in account and valid input", async () => {
      const a = await makePerson(ctx);
      const b = await makePerson(ctx);
      const priv = await text(a, "private thought", "private");
      expect(
        (await b.client.post(`/v1/posts/${priv.id}/replies`, { body: "hi", clientId: cid() }))
          .statusCode,
      ).toBe(404);
      const pub = await text(a, "public thought");
      expect(
        (await anon().post(`/v1/posts/${pub.id}/replies`, { body: "hi", clientId: cid() }))
          .statusCode,
      ).toBe(401);
      expect(
        (await b.client.post(`/v1/posts/${pub.id}/replies`, { body: "", clientId: cid() }))
          .statusCode,
      ).toBe(400);
      expect(
        (
          await b.client.post(`/v1/posts/${pub.id}/replies`, {
            body: "x".repeat(501),
            clientId: cid(),
          })
        ).statusCode,
      ).toBe(400);
      expect(
        (
          await b.client.upload(
            "POST",
            `/v1/posts/${pub.id}/replies/voice?${q({ clientId: cid() })}`,
            wav(63),
          )
        ).statusCode,
      ).toBe(400);
      await a.client.post(`/v1/users/${b.username}/block`);
      expect(
        (
          await b.client.post(`/v1/posts/${pub.id}/replies`, {
            body: "still here",
            clientId: cid(),
          })
        ).statusCode,
      ).toBe(404);
      const draft = await text(a, "draft", "public", { draft: true });
      expect(
        (await a.client.post(`/v1/posts/${draft.id}/replies`, { body: "me", clientId: cid() }))
          .statusCode,
      ).toBe(404);
    });

    it("hides replies from blocked authors and follows the root's audience", async () => {
      const a = await makePerson(ctx);
      const b = await makePerson(ctx);
      const c = await makePerson(ctx);
      const root = await text(a, "thread");
      await b.client.post(`/v1/posts/${root.id}/replies`, { body: "from b", clientId: cid() });
      await c.client.post(`/v1/posts/${root.id}/replies`, { body: "from c", clientId: cid() });
      await a.client.post(`/v1/users/${b.username}/block`);
      const seen = (await a.client.get(`/v1/posts/${root.id}/replies`)).json().replies as PostDto[];
      expect(seen.map((r) => r.body)).toEqual(["from c"]);
      expect((await a.client.get(`/v1/posts/${root.id}`)).json().post.replyCount).toBe(1);
      await a.client.patch(`/v1/posts/${root.id}`, { audience: "private" });
      expect((await c.client.get(`/v1/posts/${root.id}/replies`)).statusCode).toBe(404);
      expect((await a.client.get(`/v1/posts/${root.id}/replies`)).statusCode).toBe(200);
      expect(
        (await c.client.patch(`/v1/posts/${seen[0]?.id}`, { audience: "public" })).statusCode,
      ).toBe(400); // replies have no audience
    });

    it("lets authors edit and delete their replies, and the post owner delete any reply", async () => {
      const a = await makePerson(ctx);
      const b = await makePerson(ctx);
      const c = await makePerson(ctx);
      const root = await text(a, "root");
      const rb = (
        await b.client.post(`/v1/posts/${root.id}/replies`, { body: "b1", clientId: cid() })
      ).json().reply as PostDto;
      const rc = (
        await c.client.upload(
          "POST",
          `/v1/posts/${root.id}/replies/voice?${q({ clientId: cid() })}`,
          wav(2),
        )
      ).json().reply as PostDto;
      expect(
        (await b.client.patch(`/v1/posts/${rb.id}`, { body: "b1 edited" })).json().post.body,
      ).toBe("b1 edited");
      expect((await c.client.del(`/v1/posts/${rb.id}`)).statusCode).toBe(404);
      expect((await b.client.del(`/v1/posts/${rb.id}`)).statusCode).toBe(204);
      expect(await mediaKeys(rc.id)).toHaveLength(1);
      expect((await a.client.del(`/v1/posts/${rc.id}`)).statusCode).toBe(204); // the post's owner
      expect(await mediaKeys(rc.id)).toHaveLength(0);
      expect((await anon().get(`/v1/posts/${root.id}`)).json().post.replyCount).toBe(0);
    });

    it("deleting a post deletes its replies and their recordings", async () => {
      const a = await makePerson(ctx);
      const b = await makePerson(ctx);
      const root = (await voice(a, wav(2))).json().post as PostDto;
      const rep = (
        await b.client.upload(
          "POST",
          `/v1/posts/${root.id}/replies/voice?${q({ clientId: cid() })}`,
          wav(2),
        )
      ).json().reply as PostDto;
      expect((await a.client.del(`/v1/posts/${root.id}`)).statusCode).toBe(204);
      expect(await mediaKeys(root.id)).toHaveLength(0);
      expect(await mediaKeys(rep.id)).toHaveLength(0);
      expect((await anon().get(`/v1/posts/${rep.id}`)).statusCode).toBe(404);
    });
  });

  describe("reports about posts", () => {
    it("keeps a snapshot and a copy of the recording, and de-duplicates", async () => {
      const a = await makePerson(ctx);
      const b = await makePerson(ctx);
      const p = (await voice(a, wav(2), "public", "reportable")).json().post as PostDto;
      const r = await b.client.post("/v1/reports", {
        target: "post",
        id: p.id,
        reason: "harassment",
        details: "rude",
        block: true,
      });
      expect(r.statusCode, r.body).toBe(201);
      const row = (
        await ctx.db.execute<{
          post_id: string;
          target_user_id: string;
          snapshot: { body: string };
          evidence_key: string;
        }>(
          sql`select post_id, target_user_id, snapshot, evidence_key from reports where id = ${r.json().id}`,
        )
      ).rows[0];
      expect(row).toMatchObject({ post_id: p.id, target_user_id: a.userId });
      expect(row?.snapshot.body).toBe("reportable");
      expect(ctx.storage.files.has(row?.evidence_key as string)).toBe(true);
      // evidence outlives the post
      await a.client.del(`/v1/posts/${p.id}`);
      expect(ctx.storage.files.has(row?.evidence_key as string)).toBe(true);
      // the reporter blocked the author
      expect(
        (await b.client.get("/v1/me/blocks"))
          .json()
          .items.map((x: { username: string }) => x.username),
      ).toContain(a.username);
    });

    it("de-duplicates, refuses your own post, and treats hidden posts as missing", async () => {
      const a = await makePerson(ctx);
      const b = await makePerson(ctx);
      const p = await text(a, "mean words");
      const one = await b.client.post("/v1/reports", { target: "post", id: p.id, reason: "spam" });
      const two = await b.client.post("/v1/reports", { target: "post", id: p.id, reason: "spam" });
      expect(two.json().id).toBe(one.json().id);
      expect(
        (await a.client.post("/v1/reports", { target: "post", id: p.id, reason: "spam" }))
          .statusCode,
      ).toBe(400);
      const priv = await text(a, "private", "private");
      expect(
        (await b.client.post("/v1/reports", { target: "post", id: priv.id, reason: "spam" }))
          .statusCode,
      ).toBe(404);
      expect(
        (await b.client.post("/v1/reports", { target: "post", id: "nope", reason: "spam" }))
          .statusCode,
      ).toBe(404);
    });
  });

  describe("account deletion", () => {
    it("purges a person's posts, replies under them and every file", async () => {
      const a = await makePerson(ctx);
      const b = await makePerson(ctx);
      const v = (await voice(a, wav(2))).json().post as PostDto;
      const t = await text(a, "bye");
      const vd = await vid(a, video());
      await waitDone();
      const rep = (
        await b.client.upload(
          "POST",
          `/v1/posts/${t.id}/replies/voice?${q({ clientId: cid() })}`,
          wav(2),
        )
      ).json().reply as PostDto;
      const vdId = vd.json().post.id as string;
      expect((await mediaKeys(vdId)).length).toBe(2);
      await ctx.db.execute(
        sql`update users set status = 'pending_deletion', deletion_requested_at = now() - interval '40 days' where id = ${a.userId}`,
      );
      await purgeAccounts({
        db: ctx.db,
        env: ctx.env,
        storage: ctx.storage,
        log: { info() {} } as never,
      });
      for (const id of [v.id, t.id, vdId, rep.id]) expect(await mediaKeys(id), id).toHaveLength(0);
      const left = await ctx.db.execute(
        sql`select 1 from posts where id in (${v.id}, ${t.id}, ${vdId}, ${rep.id})`,
      );
      expect(left.rows).toHaveLength(0);
    }, 60_000);
  });
});
