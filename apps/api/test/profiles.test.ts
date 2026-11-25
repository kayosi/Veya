import { createServer } from "node:http";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client, type Ctx, makePerson, uniq } from "./client";
import { createTestContext, TEST_DATABASE_URL } from "./helpers";
import { jpegWithGps, ogg, png, videoMp4, wav } from "./media-fixtures";

const d = TEST_DATABASE_URL ? describe : describe.skip;

d("profiles, onboarding and media (integration)", () => {
  let ctx: Ctx;
  beforeAll(async () => {
    ctx = await createTestContext();
  });
  afterAll(async () => ctx.close());

  describe("onboarding and profile editing", () => {
    it("starts incomplete and hidden, then becomes visible once onboarding completes", async () => {
      const p = await makePerson(ctx, { onboard: false });
      const viewer = await makePerson(ctx);
      expect((await p.client.get("/v1/me")).json().user.onboardingCompleted).toBe(false);
      expect((await viewer.client.get(`/v1/users/${p.username}`)).statusCode).toBe(404);
      await p.client.patch("/v1/me/profile", { primaryLanguage: "sw", languages: ["sw", "en"] });
      expect((await p.client.post("/v1/me/onboarding/complete")).statusCode).toBe(200);
      expect((await viewer.client.get(`/v1/users/${p.username}`)).statusCode).toBe(200);
    });

    it("cannot finish onboarding without a preferred language or a verified email", async () => {
      const p = await makePerson(ctx, { onboard: false });
      const res = await p.client.post("/v1/me/onboarding/complete");
      expect(res.statusCode).toBe(400);
      expect(JSON.stringify(res.json().error.issues)).toContain("primaryLanguage");
      const u = await makePerson(ctx, { verify: false });
      expect((await u.client.post("/v1/me/onboarding/complete")).json().error.code).toBe(
        "EMAIL_NOT_VERIFIED",
      );
    });

    it("saves bio, languages, interests, openness and the preferred language", async () => {
      const p = await makePerson(ctx);
      const interests = (await p.client.get("/v1/interests")).json().items as { slug: string }[];
      expect(interests.length).toBeGreaterThan(20);
      const res = await p.client.patch("/v1/me/profile", {
        displayName: "Amina W.",
        bio: "Radio host. Loves long walks & short stories.",
        primaryLanguage: "sw",
        languages: ["sw", "en", "fr"],
        interests: ["music", "travel"],
        openTo: ["friendship", "language_practice"],
        countryCode: "KE",
        timeZone: "Africa/Nairobi",
      });
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json().user.profile).toMatchObject({
        displayName: "Amina W.",
        primaryLanguage: "sw",
        languages: ["en", "fr", "sw"],
        interests: ["music", "travel"],
        openTo: ["friendship", "language_practice"],
        countryCode: "KE",
      });
    });

    it.each([
      ["an unknown interest", { interests: ["not-a-real-interest"] }],
      ["too many interests", { interests: Array.from({ length: 11 }, (_, i) => `x${i}x`) }],
      ["an over-long bio", { bio: "x".repeat(281) }],
      ["a bad language code", { primaryLanguage: "english!" }],
      ["an unknown time zone", { timeZone: "Mars/Olympus" }],
      ["an unknown openTo value", { openTo: ["dating"] }],
      ["invisible characters in the name", { displayName: "A​dmin" }],
    ])("rejects %s", async (_n, body) => {
      const p = await makePerson(ctx);
      expect((await p.client.patch("/v1/me/profile", body)).statusCode).toBe(400);
    });

    it("refuses fields that must never be client-controlled (mass assignment)", async () => {
      const p = await makePerson(ctx);
      for (const field of [
        { userId: "x" },
        { id: "x" },
        { status: "suspended" },
        { avatarKey: "avatars/x" },
        { email: "a@b.co" },
        { onboardingCompletedAt: null },
        { handle: "root" },
      ]) {
        expect(
          (await p.client.patch("/v1/me/profile", field)).statusCode,
          JSON.stringify(field),
        ).toBe(400);
      }
    });

    it("keeps voice introductions and photos optional: a profile works without either", async () => {
      const p = await makePerson(ctx);
      const me = (await p.client.get("/v1/me")).json().user;
      expect(me.profile.avatarUrl).toBeNull();
      expect(me.profile.voiceIntro).toBeNull();
    });
  });

  describe("usernames", () => {
    it("reports availability without leaking anything not already public", async () => {
      const p = await makePerson(ctx);
      const taken = await new Client(ctx.app).get(`/v1/usernames/${p.username}/available`);
      expect(taken.json()).toEqual({ available: false });
      expect(
        (await new Client(ctx.app).get(`/v1/usernames/free_${uniq()}/available`)).json(),
      ).toEqual({ available: true });
      expect((await new Client(ctx.app).get("/v1/usernames/admin/available")).json()).toEqual({
        available: false,
      });
    });

    it("limits username changes to once per cooldown and keeps names unique", async () => {
      const a = await makePerson(ctx);
      const b = await makePerson(ctx);
      const fresh = `fresh_${uniq()}`;
      expect((await a.client.put("/v1/me/username", { username: b.username })).statusCode).toBe(
        409,
      );
      expect((await a.client.put("/v1/me/username", { username: "admin" })).statusCode).toBe(409);
      expect((await a.client.put("/v1/me/username", { username: fresh })).statusCode).toBe(200);
      expect(
        (await a.client.put("/v1/me/username", { username: `again_${uniq()}` })).statusCode,
      ).toBe(409);
      expect((await b.client.get(`/v1/users/${fresh}`)).statusCode).toBe(200);
    });
  });

  describe("profile photo", () => {
    it("re-encodes to a 512px WebP and strips EXIF/GPS metadata", async () => {
      const p = await makePerson(ctx);
      const input = await jpegWithGps();
      expect((await sharp(input).metadata()).exif).toBeDefined(); // the fixture really contains EXIF
      const res = await p.client.upload("PUT", "/v1/me/avatar", input, "me.jpg", "image/jpeg");
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json().user.profile.avatarUrl).toContain(`/v1/users/${p.username}/avatar`);
      const stored = [...ctx.storage.files.entries()].find(([k]) =>
        k.startsWith(`avatars/${p.userId}/`),
      );
      expect(stored).toBeDefined();
      const meta = await sharp(stored?.[1]).metadata();
      expect(meta.format).toBe("webp");
      expect(meta.width).toBe(512);
      expect(meta.exif).toBeUndefined();
      expect(stored?.[1].includes(Buffer.from("secret-owner"))).toBe(false);
    });

    it("serves the photo with safe headers to other people", async () => {
      const p = await makePerson(ctx);
      await p.client.upload("PUT", "/v1/me/avatar", await png(), "a.png", "image/png");
      const other = await makePerson(ctx);
      const res = await other.client.get(`/v1/users/${p.username}/avatar`);
      expect(res.statusCode).toBe(200);
      expect(res.headers["content-type"]).toBe("image/webp");
      expect(res.headers["x-content-type-options"]).toBe("nosniff");
      expect((await new Client(ctx.app).get(`/v1/users/${p.username}/avatar`)).statusCode).toBe(
        200,
      ); // public profile
    });

    it.each([
      [
        "an SVG (script risk)",
        Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'),
        "x.svg",
        "image/svg+xml",
      ],
      [
        "a text file renamed to .jpg",
        Buffer.from("just text, not an image at all"),
        "x.jpg",
        "image/jpeg",
      ],
      [
        "a PHP file with an image extension",
        Buffer.from("<?php system($_GET['c']); ?>"),
        "x.png",
        "image/png",
      ],
    ])("rejects %s", async (_n, data, name, mime) => {
      const p = await makePerson(ctx);
      expect((await p.client.upload("PUT", "/v1/me/avatar", data, name, mime)).statusCode).toBe(
        400,
      );
    });

    it("rejects oversized files with a 413 in the documented shape", async () => {
      const p = await makePerson(ctx);
      const res = await p.client.upload(
        "PUT",
        "/v1/me/avatar",
        Buffer.alloc(5 * 1024 * 1024 + 10, 1),
        "big.jpg",
        "image/jpeg",
      );
      expect(res.statusCode).toBe(413);
      expect(res.json().error.code).toBe("PAYLOAD_TOO_LARGE");
    });

    it("replaces and removes the stored file", async () => {
      const p = await makePerson(ctx);
      await p.client.upload("PUT", "/v1/me/avatar", await png(), "a.png");
      await p.client.upload("PUT", "/v1/me/avatar", await png(), "b.png");
      const mine = () =>
        [...ctx.storage.files.keys()].filter((k) => k.startsWith(`avatars/${p.userId}/`));
      expect(mine()).toHaveLength(1);
      expect((await p.client.del("/v1/me/avatar")).json().user.profile.avatarUrl).toBeNull();
      expect(mine()).toHaveLength(0);
    });

    it("requires a signed-in user", async () => {
      expect(
        (await new Client(ctx.app).upload("PUT", "/v1/me/avatar", await png())).statusCode,
      ).toBe(401);
    });
  });

  describe("voice introduction", () => {
    it("accepts natural speech, normalises it to a small MP3 and labels it natural", async () => {
      const p = await makePerson(ctx);
      const res = await p.client.upload(
        "PUT",
        "/v1/me/voice-intro",
        wav(4),
        "intro.wav",
        "audio/wav",
      );
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json().user.profile.voiceIntro).toMatchObject({ kind: "natural", seconds: 4 });
      const stored = [...ctx.storage.files.entries()].find(([k]) =>
        k.startsWith(`voice-intros/${p.userId}/`),
      );
      expect(stored?.[0]).toMatch(/\.mp3$/);
      expect(stored?.[1].length).toBeLessThan(100_000);
      const other = await makePerson(ctx);
      const got = await other.client.get(`/v1/users/${p.username}/voice-intro`);
      expect(got.statusCode).toBe(200);
      expect(got.headers["content-type"]).toBe("audio/mpeg");
    });

    it("accepts Ogg and supports HTTP range requests (needed for iOS playback)", async () => {
      const p = await makePerson(ctx);
      expect((await p.client.upload("PUT", "/v1/me/voice-intro", ogg(3), "i.ogg")).statusCode).toBe(
        200,
      );
      const part = await p.client.req("GET", `/v1/users/${p.username}/voice-intro`, {
        headers: { range: "bytes=0-99" },
      });
      expect(part.statusCode).toBe(206);
      expect(part.rawPayload.length).toBe(100);
      expect(part.headers["content-range"]).toMatch(/^bytes 0-99\/\d+$/);
      expect(
        (
          await p.client.req("GET", `/v1/users/${p.username}/voice-intro`, {
            headers: { range: "bytes=999999999-" },
          })
        ).statusCode,
      ).toBe(416);
    });

    it("rejects non-audio, video, too-short and too-long uploads", async () => {
      const p = await makePerson(ctx);
      expect(
        (
          await p.client.upload(
            "PUT",
            "/v1/me/voice-intro",
            Buffer.from("this is not audio at all, sorry"),
          )
        ).statusCode,
      ).toBe(400);
      expect(
        (await p.client.upload("PUT", "/v1/me/voice-intro", videoMp4(), "v.mp4")).statusCode,
      ).toBe(400);
      expect((await p.client.upload("PUT", "/v1/me/voice-intro", wav(0.3))).statusCode).toBe(400);
      const long = await p.client.upload("PUT", "/v1/me/voice-intro", wav(50));
      expect(long.statusCode).toBe(400);
      expect(long.json().error.issues ?? long.json().error.message).toBeTruthy();
      expect((await p.client.get("/v1/me")).json().user.profile.voiceIntro).toBeNull();
    });

    it("lets people remove it and deletes the file", async () => {
      const p = await makePerson(ctx);
      await p.client.upload("PUT", "/v1/me/voice-intro", wav(3));
      expect(
        [...ctx.storage.files.keys()].some((k) => k.startsWith(`voice-intros/${p.userId}/`)),
      ).toBe(true);
      expect((await p.client.del("/v1/me/voice-intro")).json().user.profile.voiceIntro).toBeNull();
      expect(
        [...ctx.storage.files.keys()].some((k) => k.startsWith(`voice-intros/${p.userId}/`)),
      ).toBe(false);
    });

    it("imports a kept musical-voice result and marks it musical", async () => {
      const mp3 = (await import("./media-fixtures")).ffmpeg([
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=440:duration=3",
        "-f",
        "mp3",
        "pipe:1",
      ]);
      const savedId = "a".repeat(32);
      const engine = createServer((req, res) => {
        if (req.url === `/v1/saved/${savedId}/audio.mp3`) {
          res.writeHead(200, { "content-type": "audio/mpeg" });
          res.end(mp3);
        } else {
          res.writeHead(404);
          res.end();
        }
      });
      await new Promise<void>((r) => engine.listen(0, "127.0.0.1", r));
      const port = (engine.address() as { port: number }).port;
      const withEngine = await createTestContext({ VOICE_ENGINE_URL: `http://127.0.0.1:${port}` });
      try {
        const p = await makePerson(withEngine);
        const ok = await p.client.post("/v1/me/voice-intro/import", { savedId });
        expect(ok.statusCode, ok.body).toBe(200);
        expect(ok.json().user.profile.voiceIntro.kind).toBe("musical");
        expect(
          (await p.client.post("/v1/me/voice-intro/import", { savedId: "b".repeat(32) }))
            .statusCode,
        ).toBe(404);
        expect(
          (await p.client.post("/v1/me/voice-intro/import", { savedId: "../../etc/passwd" }))
            .statusCode,
        ).toBe(400);
      } finally {
        await withEngine.close();
        engine.close();
      }
    });

    it("reports the studio as unavailable when it isn't configured", async () => {
      const p = await makePerson(ctx);
      const res = await p.client.post("/v1/me/voice-intro/import", { savedId: "a".repeat(32) });
      expect(res.statusCode).toBe(503);
    });
  });

  describe("location", () => {
    it("stays private by default and shows only the country when the person opts in", async () => {
      const p = await makePerson(ctx);
      await p.client.patch("/v1/me/profile", { countryCode: "KE", timeZone: "Africa/Nairobi" });
      const viewer = await makePerson(ctx);
      expect(
        (await viewer.client.get(`/v1/users/${p.username}`)).json().profile.countryCode,
      ).toBeNull();
      await p.client.patch("/v1/me/preferences", { locationSharing: "country" });
      const shown = (await viewer.client.get(`/v1/users/${p.username}`)).json().profile;
      expect(shown.countryCode).toBe("KE");
      expect(JSON.stringify(shown)).not.toMatch(/timeZone|Nairobi|latitude|longitude/i);
    });

    it("has no way to store precise coordinates", async () => {
      const p = await makePerson(ctx);
      for (const body of [
        { latitude: -1.28, longitude: 36.8 },
        { location: "-1.28,36.8" },
        { lat: 1, lng: 2 },
      ]) {
        expect((await p.client.patch("/v1/me/profile", body)).statusCode).toBe(400);
        expect((await p.client.patch("/v1/me/preferences", body)).statusCode).toBe(400);
      }
    });
  });

  describe("preferences", () => {
    it("has privacy-leaning defaults and persists every setting", async () => {
      const p = await makePerson(ctx);
      const defaults = (await p.client.get("/v1/me/preferences")).json().preferences;
      expect(defaults).toMatchObject({
        whoCanMessage: "following",
        profileVisibility: "public",
        locationSharing: "off",
        discoveryVisibility: "everyone",
        notifyProductEmail: false,
        notifyReactions: true,
        notifyReplies: true,
        notifyMentions: true,
        notifyCommunity: true,
        notifyReminders: false,
        analyticsOptOut: false,
      });
      const next = {
        whoCanMessage: "nobody",
        whoCanInvite: "following",
        discoveryVisibility: "hidden",
        profileVisibility: "followers",
        locationSharing: "country",
        notifyNewFollower: false,
        notifyFollowRequest: false,
        notifyMessages: false,
        notifyInvites: false,
        notifyProductEmail: true,
        sendReadReceipts: false,
        notifyReactions: false,
        notifyReplies: false,
        notifyMentions: false,
        notifyCommunity: false,
        notifyReminders: true,
        analyticsOptOut: true,
      };
      expect((await p.client.patch("/v1/me/preferences", next)).json().preferences).toEqual(next);
      expect((await p.client.get("/v1/me/preferences")).json().preferences).toEqual(next);
    });

    it("rejects invalid values", async () => {
      const p = await makePerson(ctx);
      for (const body of [
        { whoCanMessage: "anyone" },
        { profileVisibility: "secret" },
        { notifyMessages: "yes" },
        { securityEmails: false },
      ]) {
        expect(
          (await p.client.patch("/v1/me/preferences", body)).statusCode,
          JSON.stringify(body),
        ).toBe(400);
      }
    });
  });
});
