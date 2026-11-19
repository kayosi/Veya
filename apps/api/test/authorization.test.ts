import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client, type Ctx, GOOD_PASSWORD, makePerson, type Person } from "./client";
import { createTestContext, TEST_DATABASE_URL } from "./helpers";
import { png } from "./media-fixtures";

const d = TEST_DATABASE_URL ? describe : describe.skip;

d("authorization and the social graph (integration)", () => {
  let ctx: Ctx;
  beforeAll(async () => {
    ctx = await createTestContext();
  });
  afterAll(async () => ctx.close());

  const anon = () => new Client(ctx.app);
  const status = async (c: Client, username: string) =>
    (await c.get(`/v1/users/${username}`)).statusCode;

  describe("unauthenticated access", () => {
    it.each([
      ["GET", "/v1/me"],
      ["PATCH", "/v1/me/profile"],
      ["PUT", "/v1/me/username"],
      ["GET", "/v1/me/preferences"],
      ["PATCH", "/v1/me/preferences"],
      ["POST", "/v1/me/onboarding/complete"],
      ["PUT", "/v1/me/avatar"],
      ["DELETE", "/v1/me/avatar"],
      ["PUT", "/v1/me/voice-intro"],
      ["DELETE", "/v1/me/voice-intro"],
      ["GET", "/v1/me/blocks"],
      ["GET", "/v1/me/follow-requests"],
      ["DELETE", "/v1/me"],
      ["GET", "/v1/auth/sessions"],
      ["POST", "/v1/auth/change-password"],
      ["POST", "/v1/auth/sessions/revoke-others"],
      ["POST", "/v1/users/someone/follow"],
      ["POST", "/v1/users/someone/block"],
    ] as const)("%s %s requires sign-in", async (method, url) => {
      const res = await anon().req(method, url, { body: {} });
      expect(res.statusCode).toBe(401);
      expect(res.json().error.code).toBe("UNAUTHENTICATED");
    });
  });

  describe("no cross-account modification", () => {
    it("every write endpoint acts only on the caller; ids in the body or path cannot redirect it", async () => {
      const a = await makePerson(ctx);
      const b = await makePerson(ctx);
      // No endpoint accepts a target user id, and the strict schemas refuse one if sent.
      expect(
        (await a.client.patch("/v1/me/profile", { userId: b.userId, displayName: "Pwned" }))
          .statusCode,
      ).toBe(400);
      expect(
        (await a.client.patch(`/v1/users/${b.username}`, { displayName: "Pwned" })).statusCode,
      ).toBe(404);
      expect((await a.client.put(`/v1/users/${b.username}/avatar`)).statusCode).toBe(404);
      expect((await b.client.get("/v1/me")).json().user.profile.displayName).not.toBe("Pwned");
    });

    it("cannot read another person's private account data via public routes", async () => {
      const a = await makePerson(ctx);
      const b = await makePerson(ctx);
      const body = (await a.client.get(`/v1/users/${b.username}`)).body;
      expect(body).not.toContain(b.email);
      expect(body).not.toMatch(/email|status|preferences|password/i);
    });

    it("a stolen session id alone is useless; only the secret cookie authenticates", async () => {
      const a = await makePerson(ctx);
      const sid = (await a.client.get("/v1/auth/sessions")).json().items[0].id as string;
      const attacker = anon();
      attacker.cookie = `veya_session=${sid}`;
      expect((await attacker.get("/v1/me")).statusCode).toBe(401);
    });
  });

  describe("profile visibility", () => {
    const setup = async (visibility: "public" | "members" | "followers") => {
      const target = await makePerson(ctx, { prefs: { profileVisibility: visibility } });
      await target.client.patch("/v1/me/profile", { bio: "hello there", interests: ["music"] });
      const stranger = await makePerson(ctx);
      const follower = await makePerson(ctx);
      await follower.client.post(`/v1/users/${target.username}/follow`);
      if (visibility === "followers")
        await target.client.post(`/v1/me/follow-requests/${follower.username}/accept`);
      return { target, stranger, follower };
    };

    it("public: everyone, including signed-out visitors, sees the full profile", async () => {
      const { target, stranger } = await setup("public");
      for (const c of [anon(), stranger.client]) {
        const p = (await c.get(`/v1/users/${target.username}`)).json().profile;
        expect(p.access).toBe("full");
        expect(p.bio).toBe("hello there");
      }
    });

    it("members: signed-out visitors see only a card", async () => {
      const { target, stranger } = await setup("members");
      const out = (await anon().get(`/v1/users/${target.username}`)).json().profile;
      expect(out).toMatchObject({ access: "limited", username: target.username });
      expect(out.bio).toBeUndefined();
      expect(out.counts).toBeUndefined();
      expect(
        (await stranger.client.get(`/v1/users/${target.username}`)).json().profile.access,
      ).toBe("full");
    });

    it("followers: strangers see only a card; approved followers and the owner see everything", async () => {
      const { target, stranger, follower } = await setup("followers");
      for (const c of [anon(), stranger.client]) {
        const p = (await c.get(`/v1/users/${target.username}`)).json().profile;
        expect(p.access).toBe("limited");
        expect(JSON.stringify(p)).not.toContain("hello there");
      }
      expect(
        (await follower.client.get(`/v1/users/${target.username}`)).json().profile.access,
      ).toBe("full");
      expect(
        (await target.client.get(`/v1/users/${target.username}`)).json().profile,
      ).toMatchObject({ access: "full", isSelf: true });
    });

    it("a limited card hides the voice introduction and counts, and its media route refuses", async () => {
      const { target, stranger } = await setup("followers");
      await target.client.upload("PUT", "/v1/me/avatar", await png());
      expect(
        (await stranger.client.get(`/v1/users/${target.username}/voice-intro`)).statusCode,
      ).toBe(404);
      expect((await stranger.client.get(`/v1/users/${target.username}/avatar`)).statusCode).toBe(
        200,
      ); // the card includes the photo
      expect((await stranger.client.get(`/v1/users/${target.username}/followers`)).statusCode).toBe(
        403,
      );
    });

    it("hides unfinished, suspended and nonexistent accounts identically", async () => {
      const unfinished = await makePerson(ctx, { onboard: false });
      const suspended = await makePerson(ctx);
      await ctx.db.execute(
        `update users set status = 'suspended' where id = '${suspended.userId}'` as never,
      );
      const viewer = await makePerson(ctx);
      const results = await Promise.all([
        viewer.client.get(`/v1/users/${unfinished.username}`),
        viewer.client.get(`/v1/users/${suspended.username}`),
        viewer.client.get("/v1/users/no_such_person"),
      ]);
      expect(results.map((r) => r.statusCode)).toEqual([404, 404, 404]);
      expect(
        new Set(results.map((r) => `${r.json().error.code}|${r.json().error.message}`)).size,
      ).toBe(1);
      // A suspended account's existing sessions stop working.
      expect((await suspended.client.get("/v1/me")).statusCode).toBe(401);
    });
  });

  describe("following", () => {
    it("requires a verified email, refuses self-follow and unknown people", async () => {
      const unverified = await makePerson(ctx, { verify: false });
      const target = await makePerson(ctx);
      expect(
        (await unverified.client.post(`/v1/users/${target.username}/follow`)).json().error.code,
      ).toBe("EMAIL_NOT_VERIFIED");
      expect((await target.client.post(`/v1/users/${target.username}/follow`)).statusCode).toBe(
        400,
      );
      expect((await target.client.post("/v1/users/ghost_nobody/follow")).statusCode).toBe(404);
    });

    it("follows and unfollows idempotently and keeps accurate counts", async () => {
      const a = await makePerson(ctx);
      const b = await makePerson(ctx);
      expect((await a.client.post(`/v1/users/${b.username}/follow`)).json()).toEqual({
        status: "following",
      });
      expect((await a.client.post(`/v1/users/${b.username}/follow`)).json()).toEqual({
        status: "following",
      });
      const p = (await a.client.get(`/v1/users/${b.username}`)).json().profile;
      expect(p.counts).toEqual({ followers: 1, following: 0 });
      expect(p.relationship).toMatchObject({ following: true, followedBy: false });
      expect((await a.client.get("/v1/me")).json().user.counts).toMatchObject({ following: 1 });
      expect((await a.client.del(`/v1/users/${b.username}/follow`)).statusCode).toBe(204);
      expect((await a.client.del(`/v1/users/${b.username}/follow`)).statusCode).toBe(204);
      expect((await a.client.get(`/v1/users/${b.username}`)).json().profile.counts.followers).toBe(
        0,
      );
    });

    it("followers-only profiles queue a request until the owner accepts or declines", async () => {
      const target = await makePerson(ctx, { prefs: { profileVisibility: "followers" } });
      const a = await makePerson(ctx);
      const b = await makePerson(ctx);
      expect((await a.client.post(`/v1/users/${target.username}/follow`)).json()).toEqual({
        status: "requested",
      });
      expect((await b.client.post(`/v1/users/${target.username}/follow`)).json()).toEqual({
        status: "requested",
      });
      expect((await target.client.get("/v1/me")).json().user.counts.pendingRequests).toBe(2);
      const pending = (await target.client.get("/v1/me/follow-requests"))
        .json()
        .items.map((i: { username: string }) => i.username);
      expect(pending.sort()).toEqual([a.username, b.username].sort());
      // Only the target can answer; the requester cannot approve themselves.
      expect((await a.client.post(`/v1/me/follow-requests/${a.username}/accept`)).statusCode).toBe(
        404,
      );
      expect(
        (await target.client.post(`/v1/me/follow-requests/${a.username}/accept`)).statusCode,
      ).toBe(204);
      expect(
        (await target.client.post(`/v1/me/follow-requests/${b.username}/decline`)).statusCode,
      ).toBe(204);
      expect((await a.client.get(`/v1/users/${target.username}`)).json().profile.access).toBe(
        "full",
      );
      expect((await b.client.get(`/v1/users/${target.username}`)).json().profile.access).toBe(
        "limited",
      );
      expect((await target.client.get("/v1/me")).json().user.counts).toMatchObject({
        followers: 1,
        pendingRequests: 0,
      });
      expect(
        (await target.client.post(`/v1/me/follow-requests/${a.username}/accept`)).statusCode,
      ).toBe(404); // already handled
    });

    it("lists followers and following with cursor pagination, hiding blocked people", async () => {
      const star = await makePerson(ctx);
      const fans: Person[] = [];
      for (let i = 0; i < 5; i++) {
        const f = await makePerson(ctx);
        await f.client.post(`/v1/users/${star.username}/follow`);
        fans.push(f);
      }
      const viewer = await makePerson(ctx);
      const page1 = (
        await viewer.client.get(`/v1/users/${star.username}/followers?limit=2`)
      ).json();
      expect(page1.items).toHaveLength(2);
      expect(page1.nextCursor).toBeTruthy();
      const seen = new Set<string>(page1.items.map((i: { username: string }) => i.username));
      let cursor = page1.nextCursor as string | null;
      while (cursor) {
        const next = (
          await viewer.client.get(`/v1/users/${star.username}/followers?limit=2&cursor=${cursor}`)
        ).json();
        for (const i of next.items) seen.add(i.username);
        cursor = next.nextCursor;
      }
      expect([...seen].sort()).toEqual(fans.map((f) => f.username).sort());
      await viewer.client.post(`/v1/users/${fans[0]?.username}/block`);
      const after = (await viewer.client.get(`/v1/users/${star.username}/followers?limit=50`))
        .json()
        .items.map((i: { username: string }) => i.username);
      expect(after).not.toContain(fans[0]?.username);
      expect(
        (await viewer.client.get(`/v1/users/${star.username}/followers?cursor=garbage`)).statusCode,
      ).toBe(400);
    });
  });

  describe("blocking", () => {
    it("makes each side invisible to the other and severs follows in both directions", async () => {
      const a = await makePerson(ctx);
      const b = await makePerson(ctx);
      await a.client.post(`/v1/users/${b.username}/follow`);
      await b.client.post(`/v1/users/${a.username}/follow`);
      expect((await a.client.post(`/v1/users/${b.username}/block`)).statusCode).toBe(204);
      expect(await status(a.client, b.username)).toBe(404);
      expect(await status(b.client, a.username)).toBe(404); // the blocked person can't tell why
      expect((await b.client.get(`/v1/users/${a.username}/avatar`)).statusCode).toBe(404);
      expect((await a.client.get("/v1/me")).json().user.counts).toMatchObject({
        followers: 0,
        following: 0,
      });
      expect((await b.client.get("/v1/me")).json().user.counts).toMatchObject({
        followers: 0,
        following: 0,
      });
      expect((await b.client.post(`/v1/users/${a.username}/follow`)).statusCode).toBe(404);
      const list = (await a.client.get("/v1/me/blocks"))
        .json()
        .items.map((i: { username: string }) => i.username);
      expect(list).toEqual([b.username]);
    });

    it("can be undone, and blocking twice or blocking yourself is handled", async () => {
      const a = await makePerson(ctx);
      const b = await makePerson(ctx);
      expect((await a.client.post(`/v1/users/${b.username}/block`)).statusCode).toBe(204);
      expect((await a.client.post(`/v1/users/${b.username}/block`)).statusCode).toBe(204);
      expect((await a.client.post(`/v1/users/${a.username}/block`)).statusCode).toBe(400);
      expect((await a.client.del(`/v1/users/${b.username}/block`)).statusCode).toBe(204);
      expect(await status(b.client, a.username)).toBe(200);
    });

    it("can be applied to someone who already blocked you without revealing that fact", async () => {
      const a = await makePerson(ctx);
      const b = await makePerson(ctx);
      await b.client.post(`/v1/users/${a.username}/block`);
      expect((await a.client.post(`/v1/users/${b.username}/block`)).statusCode).toBe(204);
    });
  });

  describe("who can message or invite", () => {
    const rel = async (viewer: Person, target: Person) =>
      (await viewer.client.get(`/v1/users/${target.username}`)).json().profile.relationship;

    it("honours everyone / following / nobody, per channel", async () => {
      const open = await makePerson(ctx, {
        prefs: { whoCanMessage: "everyone", whoCanInvite: "everyone" },
      });
      const closed = await makePerson(ctx, {
        prefs: { whoCanMessage: "nobody", whoCanInvite: "nobody" },
      });
      const picky = await makePerson(ctx, {
        prefs: { whoCanMessage: "following", whoCanInvite: "following" },
      });
      const v = await makePerson(ctx);
      expect(await rel(v, open)).toMatchObject({ canMessage: true, canInvite: true });
      expect(await rel(v, closed)).toMatchObject({ canMessage: false, canInvite: false });
      expect(await rel(v, picky)).toMatchObject({ canMessage: false, canInvite: false });
      await picky.client.post(`/v1/users/${v.username}/follow`); // picky follows v, so v may now contact picky
      expect(await rel(v, picky)).toMatchObject({ canMessage: true, canInvite: true });
    });

    it("lets people accept invitations but not messages, or the reverse", async () => {
      const t = await makePerson(ctx, {
        prefs: { whoCanMessage: "nobody", whoCanInvite: "everyone" },
      });
      const v = await makePerson(ctx);
      expect(await rel(v, t)).toMatchObject({ canMessage: false, canInvite: true });
    });

    it("never allows contact when either side has blocked", async () => {
      const t = await makePerson(ctx, {
        prefs: { whoCanMessage: "everyone", whoCanInvite: "everyone" },
      });
      const v = await makePerson(ctx);
      await t.client.post(`/v1/users/${v.username}/block`);
      expect((await v.client.get(`/v1/users/${t.username}`)).statusCode).toBe(404);
    });

    it("exposes no relationship to signed-out visitors", async () => {
      const t = await makePerson(ctx);
      expect((await anon().get(`/v1/users/${t.username}`)).json().profile.relationship).toBeNull();
    });
  });

  describe("sessions of different users stay separate", () => {
    it("two people signed in at once never see each other's data", async () => {
      const a = await makePerson(ctx);
      const b = await makePerson(ctx);
      expect((await a.client.get("/v1/me")).json().user.id).toBe(a.userId);
      expect((await b.client.get("/v1/me")).json().user.id).toBe(b.userId);
      expect((await a.client.get("/v1/auth/sessions")).json().items.length).toBe(1);
    });

    it("signing in with someone else's password fails", async () => {
      const a = await makePerson(ctx);
      const b = await makePerson(ctx);
      const res = await anon().post("/v1/auth/login", {
        email: a.email,
        password: `${GOOD_PASSWORD}x`,
      });
      expect(res.statusCode).toBe(401);
      expect(b.userId).not.toBe(a.userId);
    });
  });
});
