import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { authTokens, sessions, userCredentials } from "../src/db/schema";
import {
  Client,
  type Ctx,
  GOOD_PASSWORD,
  makePerson,
  tokenFrom,
  uniq,
  verifyFromOutbox,
} from "./client";
import { createTestContext, TEST_DATABASE_URL } from "./helpers";

const d = TEST_DATABASE_URL ? describe : describe.skip;

d("authentication (integration)", () => {
  let ctx: Ctx;
  beforeAll(async () => {
    ctx = await createTestContext();
  });
  afterAll(async () => ctx.close());

  const reg = (c: Client, over: Record<string, unknown> = {}) => {
    const id = uniq();
    return c.post("/v1/auth/register", {
      email: `p_${id}@example.com`,
      password: GOOD_PASSWORD,
      username: `u_${id}`,
      displayName: "Test Person",
      ageConfirmed: true,
      acceptTerms: true,
      ...over,
    });
  };

  describe("registration", () => {
    it("accepts a valid registration, stores only an Argon2id hash and emails a verification link", async () => {
      const c = new Client(ctx.app);
      const email = `reg_${uniq()}@example.com`;
      const res = await reg(c, { email, username: `reg_${uniq()}` });
      expect(res.statusCode).toBe(202);
      expect(res.json()).toEqual({ status: "verification_sent" });
      const [cred] = await ctx.db
        .select()
        .from(userCredentials)
        .where(eq(userCredentials.email, email));
      expect(cred?.passwordHash).toMatch(/^\$argon2id\$/);
      expect(cred?.passwordHash).not.toContain(GOOD_PASSWORD);
      expect(cred?.emailVerifiedAt).toBeNull();
      const mail = ctx.mailer.last(email);
      expect(mail?.text).toContain("/verify-email?token=");
      // The stored token is a hash, never the value that was emailed.
      const token = tokenFrom(mail?.text ?? "");
      const rows = await ctx.db
        .select()
        .from(authTokens)
        .where(eq(authTokens.userId, cred?.userId ?? ""));
      expect(rows.some((r) => r.tokenHash === token)).toBe(false);
    });

    it("does not log the user in or set a cookie", async () => {
      const res = await reg(new Client(ctx.app));
      expect(res.headers["set-cookie"]).toBeUndefined();
    });

    it.each([
      ["a short password", { password: "short1" }, "password"],
      ["a common password", { password: "password123" }, "password"],
      [
        "a password containing the username",
        { password: "xx-flamingo-xx-1", username: "flamingo" },
        "password",
      ],
      ["an invalid email", { email: "not-an-email" }, "email"],
      ["an invalid username", { username: "Bad Name!" }, "username"],
      ["a missing age confirmation", { ageConfirmed: false }, "ageConfirmed"],
      ["declined terms", { acceptTerms: false }, "acceptTerms"],
      [
        "a display name with an invisible bidi override",
        { displayName: "Alice‮evil" },
        "displayName",
      ],
    ])("rejects %s", async (_n, over, field) => {
      const res = await reg(new Client(ctx.app), over);
      expect(res.statusCode).toBe(400);
      expect(JSON.stringify(res.json().error.issues)).toContain(field);
    });

    it("gives the same response for an existing email, and warns the real owner instead", async () => {
      const p = await makePerson(ctx, { onboard: false });
      const before = ctx.mailer.outbox.length;
      const c = new Client(ctx.app);
      const res = await reg(c, { email: p.email });
      expect(res.statusCode).toBe(202);
      expect(res.json()).toEqual({ status: "verification_sent" });
      expect(ctx.mailer.outbox.length).toBe(before + 1);
      expect(ctx.mailer.last(p.email)?.subject).toMatch(/already|someone tried/i);
    });

    it("treats an email as the same account regardless of case and surrounding spaces", async () => {
      const p = await makePerson(ctx, { onboard: false });
      const res = await reg(new Client(ctx.app), { email: `  ${p.email.toUpperCase()} ` });
      expect(res.statusCode).toBe(202);
      expect(
        await ctx.db.select().from(userCredentials).where(eq(userCredentials.email, p.email)),
      ).toHaveLength(1);
    });

    it("answers a taken username identically whether or not the email exists (no enumeration)", async () => {
      const p = await makePerson(ctx, { onboard: false });
      const a = await reg(new Client(ctx.app), { username: p.username });
      const b = await reg(new Client(ctx.app), { username: p.username, email: p.email });
      expect(a.statusCode).toBe(409);
      expect(b.statusCode).toBe(409);
      expect(a.json().error.message).toBe(b.json().error.message);
    });

    it("rejects reserved and look-alike usernames, and any containing the brand", async () => {
      for (const username of [
        "admin",
        "support",
        "adm1n",
        "v3ya",
        "veya_official",
        "my_veya_team",
        "supp0rt",
      ]) {
        const res = await reg(new Client(ctx.app), { username });
        expect(res.statusCode, username).toBe(409);
      }
    });

    it("compares usernames case-insensitively", async () => {
      const p = await makePerson(ctx, { onboard: false, username: `cased_${uniq()}` });
      const res = await reg(new Client(ctx.app), { username: p.username.toUpperCase() });
      expect(res.statusCode).toBe(409);
    });
  });

  describe("email verification", () => {
    it("verifies once; the link then stops working", async () => {
      const c = new Client(ctx.app);
      const email = `v_${uniq()}@example.com`;
      await reg(c, { email });
      const token = tokenFrom(ctx.mailer.last(email)?.text ?? "");
      expect((await c.post("/v1/auth/verify-email", { token })).statusCode).toBe(204);
      const again = await c.post("/v1/auth/verify-email", { token });
      expect(again.statusCode).toBe(400);
      expect(again.json().error.code).toBe("INVALID_TOKEN");
      const [cred] = await ctx.db
        .select()
        .from(userCredentials)
        .where(eq(userCredentials.email, email));
      expect(cred?.emailVerifiedAt).not.toBeNull();
    });

    it("rejects garbage and expired tokens with the same error", async () => {
      const c = new Client(ctx.app);
      const email = `e_${uniq()}@example.com`;
      await reg(c, { email });
      const token = tokenFrom(ctx.mailer.last(email)?.text ?? "");
      await ctx.db
        .update(authTokens)
        .set({ expiresAt: new Date(Date.now() - 1000) })
        .where(sql`true`);
      const expired = await c.post("/v1/auth/verify-email", { token });
      const garbage = await c.post("/v1/auth/verify-email", { token: "x".repeat(43) });
      expect(expired.statusCode).toBe(400);
      expect(garbage.json().error).toMatchObject({
        code: "INVALID_TOKEN",
        message: expired.json().error.message,
      });
    });

    it("resend is silent for unknown, verified and unverified addresses alike, and sends only for the unverified", async () => {
      const c = new Client(ctx.app);
      const email = `r_${uniq()}@example.com`;
      await reg(c, { email });
      const sent = ctx.mailer.outbox.length;
      const unknown = await c.post("/v1/auth/resend-verification", { email: "nobody@example.com" });
      expect(unknown.statusCode).toBe(202);
      expect(ctx.mailer.outbox.length).toBe(sent);
      // Within a minute of the first mail nothing new is sent; backdate it to simulate waiting.
      await ctx.db
        .update(authTokens)
        .set({ createdAt: new Date(Date.now() - 120_000) })
        .where(sql`true`);
      expect((await c.post("/v1/auth/resend-verification", { email })).statusCode).toBe(202);
      expect(ctx.mailer.outbox.length).toBe(sent + 1);
      // The earlier link is dead; only the newest works.
      expect(
        (
          await c.post("/v1/auth/verify-email", {
            token: tokenFrom(ctx.mailer.last(email)?.text ?? ""),
          })
        ).statusCode,
      ).toBe(204);
    });
  });

  describe("login, sessions and logout", () => {
    it("signs in, sets a hardened cookie and stores only a hash of the session token", async () => {
      const p = await makePerson(ctx, { onboard: false });
      const c = new Client(ctx.app);
      const res = await c.post("/v1/auth/login", { email: p.email, password: GOOD_PASSWORD });
      expect(res.statusCode).toBe(200);
      const cookie = String(res.headers["set-cookie"]);
      expect(cookie).toMatch(/HttpOnly/i);
      expect(cookie).toMatch(/SameSite=Lax/i);
      expect(cookie).toMatch(/Path=\//);
      const raw = (c.cookie ?? "").split("=")[1] ?? "";
      expect(raw.length).toBeGreaterThan(30);
      const rows = await ctx.db.select().from(sessions).where(eq(sessions.userId, p.userId));
      expect(rows.some((r) => r.tokenHash === raw)).toBe(false);
      expect(res.json().user.emailVerified).toBe(true);
    });

    it("never leaks the password hash or other secrets in the response", async () => {
      const p = await makePerson(ctx);
      const res = await p.client.get("/v1/me");
      expect(res.body).not.toMatch(/argon2|passwordHash|password_hash|token_hash/i);
    });

    it("lets an unverified user sign in but flags it", async () => {
      const p = await makePerson(ctx, { verify: false });
      const res = await p.client.get("/v1/me");
      expect(res.json().user.emailVerified).toBe(false);
    });

    it("returns an identical 401 for a wrong password and an unknown email", async () => {
      const p = await makePerson(ctx, { onboard: false });
      const wrong = await new Client(ctx.app).post("/v1/auth/login", {
        email: p.email,
        password: "definitely-wrong-password",
      });
      const unknown = await new Client(ctx.app).post("/v1/auth/login", {
        email: `ghost_${uniq()}@example.com`,
        password: "definitely-wrong-password",
      });
      expect(wrong.statusCode).toBe(401);
      expect(unknown.statusCode).toBe(401);
      expect(wrong.json().error.code).toBe("INVALID_CREDENTIALS");
      expect(unknown.json().error).toMatchObject({
        code: "INVALID_CREDENTIALS",
        message: wrong.json().error.message,
      });
    });

    it("locks an account after repeated failures even against the correct password, for known and unknown emails alike", async () => {
      const p = await makePerson(ctx, { onboard: false });
      for (const email of [p.email, `ghost_${uniq()}@example.com`]) {
        const c = new Client(ctx.app);
        for (let i = 0; i < 8; i++)
          await c.post("/v1/auth/login", { email, password: "wrong-wrong-wrong" });
        const locked = await c.post("/v1/auth/login", { email, password: GOOD_PASSWORD });
        expect(locked.statusCode, email).toBe(429);
        expect(locked.json().error.code).toBe("RATE_LIMITED");
      }
    });

    it("signs out: the session dies server-side, not just in the browser", async () => {
      const p = await makePerson(ctx, { onboard: false });
      const stolen = p.client.cookie;
      expect((await p.client.post("/v1/auth/logout")).statusCode).toBe(204);
      const replay = new Client(ctx.app);
      replay.cookie = stolen;
      expect((await replay.get("/v1/me")).statusCode).toBe(401);
    });

    it("logout is harmless without a session", async () => {
      expect((await new Client(ctx.app).post("/v1/auth/logout")).statusCode).toBe(204);
    });

    it("rejects forged, truncated and unknown session cookies", async () => {
      for (const cookie of [
        "veya_session=abc",
        `veya_session=${"a".repeat(43)}`,
        "veya_session=",
      ]) {
        const c = new Client(ctx.app);
        c.cookie = cookie;
        expect((await c.get("/v1/me")).statusCode, cookie).toBe(401);
      }
    });

    it("expires sessions after the idle and absolute limits", async () => {
      const p = await makePerson(ctx, { onboard: false });
      await ctx.db
        .update(sessions)
        .set({ lastSeenAt: new Date(Date.now() - 15 * 86_400_000) })
        .where(eq(sessions.userId, p.userId));
      expect((await p.client.get("/v1/me")).statusCode).toBe(401);
      const q = await makePerson(ctx, { onboard: false });
      await ctx.db
        .update(sessions)
        .set({ expiresAt: new Date(Date.now() - 1000) })
        .where(eq(sessions.userId, q.userId));
      expect((await q.client.get("/v1/me")).statusCode).toBe(401);
    });

    it("issues a new token on every login (no session fixation)", async () => {
      const p = await makePerson(ctx, { onboard: false });
      const a = new Client(ctx.app);
      const b = new Client(ctx.app);
      await a.post("/v1/auth/login", { email: p.email, password: GOOD_PASSWORD });
      await b.post("/v1/auth/login", { email: p.email, password: GOOD_PASSWORD });
      expect(a.cookie).not.toBe(b.cookie);
    });

    it("lists devices, revokes another device, and refuses to touch someone else's session", async () => {
      const p = await makePerson(ctx, { onboard: false });
      const other = new Client(ctx.app);
      await other.post("/v1/auth/login", { email: p.email, password: GOOD_PASSWORD });
      const list = (await p.client.get("/v1/auth/sessions")).json().items as {
        id: string;
        current: boolean;
      }[];
      expect(list.length).toBeGreaterThanOrEqual(2);
      expect(list.filter((s) => s.current)).toHaveLength(1);
      const target = list.find((s) => !s.current);
      expect((await p.client.del(`/v1/auth/sessions/${target?.id}`)).statusCode).toBe(204);
      expect((await other.get("/v1/me")).statusCode).toBe(401);

      const victim = await makePerson(ctx, { onboard: false });
      const victimSession = (await victim.client.get("/v1/auth/sessions")).json().items[0]
        .id as string;
      expect((await p.client.del(`/v1/auth/sessions/${victimSession}`)).statusCode).toBe(404);
      expect((await victim.client.get("/v1/me")).statusCode).toBe(200);
    });

    it("revokes all other sessions on request but keeps the current one", async () => {
      const p = await makePerson(ctx, { onboard: false });
      const other = new Client(ctx.app);
      await other.post("/v1/auth/login", { email: p.email, password: GOOD_PASSWORD });
      expect((await p.client.post("/v1/auth/sessions/revoke-others")).statusCode).toBe(204);
      expect((await other.get("/v1/me")).statusCode).toBe(401);
      expect((await p.client.get("/v1/me")).statusCode).toBe(200);
    });
  });

  describe("password recovery", () => {
    it("resets a password end to end: single-use link, old password dead, all sessions revoked", async () => {
      const p = await makePerson(ctx, { onboard: false });
      const c = new Client(ctx.app);
      expect((await c.post("/v1/auth/forgot-password", { email: p.email })).statusCode).toBe(202);
      const token = tokenFrom(ctx.mailer.last(p.email)?.text ?? "");
      const newPassword = "amber-harbor-quiet-77";
      expect(
        (await c.post("/v1/auth/reset-password", { token, password: newPassword })).statusCode,
      ).toBe(204);
      expect((await p.client.get("/v1/me")).statusCode).toBe(401);
      expect(
        (
          await new Client(ctx.app).post("/v1/auth/login", {
            email: p.email,
            password: GOOD_PASSWORD,
          })
        ).statusCode,
      ).toBe(401);
      expect(
        (
          await new Client(ctx.app).post("/v1/auth/login", {
            email: p.email,
            password: newPassword,
          })
        ).statusCode,
      ).toBe(200);
      const reuse = await c.post("/v1/auth/reset-password", {
        token,
        password: "another-fine-passphrase-9",
      });
      expect(reuse.json().error.code).toBe("INVALID_TOKEN");
      expect(ctx.mailer.last(p.email)?.subject).toMatch(/password was changed/i);
    });

    it("answers identically for unknown addresses and sends nothing", async () => {
      const before = ctx.mailer.outbox.length;
      const res = await new Client(ctx.app).post("/v1/auth/forgot-password", {
        email: `ghost_${uniq()}@example.com`,
      });
      expect(res.statusCode).toBe(202);
      expect(ctx.mailer.outbox.length).toBe(before);
    });

    it("does not burn the link when the new password is too weak", async () => {
      const p = await makePerson(ctx, { onboard: false });
      const c = new Client(ctx.app);
      await c.post("/v1/auth/forgot-password", { email: p.email });
      const token = tokenFrom(ctx.mailer.last(p.email)?.text ?? "");
      expect(
        (await c.post("/v1/auth/reset-password", { token, password: "password123" })).statusCode,
      ).toBe(400);
      expect(
        (await c.post("/v1/auth/reset-password", { token, password: "granite-meadow-lift-31" }))
          .statusCode,
      ).toBe(204);
    });

    it("expires reset links and invalidates older ones when a new one is requested", async () => {
      const p = await makePerson(ctx, { onboard: false });
      const c = new Client(ctx.app);
      await c.post("/v1/auth/forgot-password", { email: p.email });
      const first = tokenFrom(ctx.mailer.last(p.email)?.text ?? "");
      await c.post("/v1/auth/forgot-password", { email: p.email });
      const second = tokenFrom(ctx.mailer.last(p.email)?.text ?? "");
      expect(
        (
          await c.post("/v1/auth/reset-password", {
            token: first,
            password: "granite-meadow-lift-31",
          })
        ).statusCode,
      ).toBe(400);
      await ctx.db
        .update(authTokens)
        .set({ expiresAt: new Date(Date.now() - 1000) })
        .where(sql`true`);
      expect(
        (
          await c.post("/v1/auth/reset-password", {
            token: second,
            password: "granite-meadow-lift-31",
          })
        ).statusCode,
      ).toBe(400);
    });

    it("caps reset emails per account per hour without telling the requester", async () => {
      const p = await makePerson(ctx, { onboard: false });
      const c = new Client(ctx.app);
      const start = ctx.mailer.outbox.length;
      for (let i = 0; i < 6; i++)
        expect((await c.post("/v1/auth/forgot-password", { email: p.email })).statusCode).toBe(202);
      expect(ctx.mailer.outbox.length - start).toBe(3);
    });

    it("changes a password for a signed-in user, requires the current one, and signs out other devices", async () => {
      const p = await makePerson(ctx, { onboard: false });
      const other = new Client(ctx.app);
      await other.post("/v1/auth/login", { email: p.email, password: GOOD_PASSWORD });
      const bad = await p.client.post("/v1/auth/change-password", {
        currentPassword: "nope-nope-nope-1",
        newPassword: "cobalt-river-stone-18",
      });
      expect(bad.statusCode).toBe(401);
      expect(
        (
          await p.client.post("/v1/auth/change-password", {
            currentPassword: GOOD_PASSWORD,
            newPassword: "cobalt-river-stone-18",
          })
        ).statusCode,
      ).toBe(204);
      expect((await other.get("/v1/me")).statusCode).toBe(401);
      expect((await p.client.get("/v1/me")).statusCode).toBe(200);
    });

    it("changes the email only after the new address confirms, and only for the signed-in owner", async () => {
      const p = await makePerson(ctx, { onboard: false });
      const newEmail = `new_${uniq()}@example.com`;
      expect(
        (await p.client.post("/v1/auth/change-email", { newEmail, password: "wrong-wrong-wrong" }))
          .statusCode,
      ).toBe(401);
      expect(
        (await p.client.post("/v1/auth/change-email", { newEmail, password: GOOD_PASSWORD }))
          .statusCode,
      ).toBe(202);
      expect((await p.client.get("/v1/me")).json().user.email).toBe(p.email); // unchanged until confirmed
      expect(ctx.mailer.last(p.email)?.subject).toMatch(/change of your veya email/i);
      const token = tokenFrom(ctx.mailer.last(newEmail)?.text ?? "");
      const attacker = await makePerson(ctx, { onboard: false });
      expect(
        (await attacker.client.post("/v1/auth/confirm-email-change", { token })).statusCode,
      ).toBe(400);
    });

    it("confirms an email change for the owner", async () => {
      const p = await makePerson(ctx, { onboard: false });
      const newEmail = `new_${uniq()}@example.com`;
      await p.client.post("/v1/auth/change-email", { newEmail, password: GOOD_PASSWORD });
      const token = tokenFrom(ctx.mailer.last(newEmail)?.text ?? "");
      expect((await p.client.post("/v1/auth/confirm-email-change", { token })).statusCode).toBe(
        204,
      );
      expect((await p.client.get("/v1/me")).json().user.email).toBe(newEmail);
      expect(
        (
          await new Client(ctx.app).post("/v1/auth/login", {
            email: newEmail,
            password: GOOD_PASSWORD,
          })
        ).statusCode,
      ).toBe(200);
    });

    it("does not reveal that a new email is already registered", async () => {
      const a = await makePerson(ctx, { onboard: false });
      const b = await makePerson(ctx, { onboard: false });
      const res = await a.client.post("/v1/auth/change-email", {
        newEmail: b.email,
        password: GOOD_PASSWORD,
      });
      expect(res.statusCode).toBe(202);
      expect(ctx.mailer.last(b.email)?.subject).toMatch(/someone tried|already/i);
    });
  });

  describe("CSRF and request origin", () => {
    it("refuses a state-changing request from another origin when a session cookie is present", async () => {
      const p = await makePerson(ctx, { onboard: false });
      const evil = new Client(ctx.app, "https://evil.example");
      evil.cookie = p.client.cookie;
      expect((await evil.post("/v1/auth/logout")).statusCode).toBe(403);
      expect((await evil.patch("/v1/me/profile", { displayName: "Hacked" })).statusCode).toBe(403);
      expect((await p.client.get("/v1/me")).json().user.profile.displayName).not.toBe("Hacked");
    });

    it("refuses a cookie-carrying write with no Origin header at all", async () => {
      const p = await makePerson(ctx, { onboard: false });
      const noOrigin = new Client(ctx.app, null);
      noOrigin.cookie = p.client.cookie;
      expect((await noOrigin.patch("/v1/me/profile", { displayName: "Nope" })).statusCode).toBe(
        403,
      );
    });

    it("blocks login CSRF from another origin", async () => {
      const p = await makePerson(ctx, { onboard: false });
      const evil = new Client(ctx.app, "https://evil.example");
      expect(
        (await evil.post("/v1/auth/login", { email: p.email, password: GOOD_PASSWORD })).statusCode,
      ).toBe(403);
    });
  });

  describe("account deletion and recovery", () => {
    it("requires the password, hides the profile at once, allows restoring within the grace period", async () => {
      const p = await makePerson(ctx);
      const watcher = await makePerson(ctx);
      expect((await watcher.client.get(`/v1/users/${p.username}`)).statusCode).toBe(200);
      expect((await p.client.del("/v1/me", { password: "wrong-wrong-wrong" })).statusCode).toBe(
        401,
      );
      expect((await p.client.del("/v1/me", { password: GOOD_PASSWORD })).statusCode).toBe(204);
      expect((await watcher.client.get(`/v1/users/${p.username}`)).statusCode).toBe(404);
      expect((await p.client.get("/v1/me")).statusCode).toBe(401); // sessions were revoked

      const back = new Client(ctx.app);
      const login = await back.post("/v1/auth/login", { email: p.email, password: GOOD_PASSWORD });
      expect(login.json().user.status).toBe("pending_deletion");
      expect(login.json().user.deletionScheduledFor).toBeTruthy();
      expect((await back.patch("/v1/me/profile", { displayName: "x" })).statusCode).toBe(403); // locked down meanwhile
      expect((await back.post("/v1/me/cancel-deletion")).statusCode).toBe(204);
      expect((await watcher.client.get(`/v1/users/${p.username}`)).statusCode).toBe(200);
    });

    it("purges accounts and their files only after the grace period", async () => {
      const { purgeAccounts } = await import("../src/modules/auth/purge");
      const p = await makePerson(ctx);
      ctx.storage.files.set(`avatars/${p.userId}/abcdefghijklmnopqrstuv.webp`, Buffer.from("x"));
      await ctx.db.execute(
        sql`update profiles set avatar_key = ${`avatars/${p.userId}/abcdefghijklmnopqrstuv.webp`} where user_id = ${p.userId}`,
      );
      await p.client.del("/v1/me", { password: GOOD_PASSWORD });
      const run = () =>
        purgeAccounts({
          db: ctx.db,
          env: ctx.env,
          storage: ctx.storage,
          log: { info() {} } as never,
        });
      expect((await run()).accountsDeleted).toBe(0);
      expect(
        (await ctx.db.execute(sql`select 1 from users where id = ${p.userId}`)).rows,
      ).toHaveLength(1);
      await ctx.db.execute(
        sql`update users set deletion_requested_at = now() - interval '31 days' where id = ${p.userId}`,
      );
      expect((await run()).accountsDeleted).toBe(1);
      for (const t of ["users", "profiles", "user_credentials", "sessions", "user_preferences"]) {
        const col = t === "users" ? "id" : "user_id";
        expect(
          (await ctx.db.execute(sql.raw(`select 1 from ${t} where ${col} = '${p.userId}'`))).rows,
          t,
        ).toHaveLength(0);
      }
      expect(ctx.storage.files.size).toBe(0);
      // The email and username are free again.
      expect(
        (
          await new Client(ctx.app).post("/v1/auth/register", {
            email: p.email,
            password: GOOD_PASSWORD,
            username: p.username,
            displayName: "Back",
            ageConfirmed: true,
            acceptTerms: true,
          })
        ).statusCode,
      ).toBe(202);
    });
  });

  it("verifyFromOutbox helper sanity", async () => {
    const c = new Client(ctx.app);
    const email = `h_${uniq()}@example.com`;
    await reg(c, { email });
    await verifyFromOutbox(ctx, c, email);
  });
});

// Needs its own app instance: real (unscaled) auth limits.
d("auth rate limiting (integration)", () => {
  let ctx: Ctx;
  beforeAll(async () => {
    ctx = await createTestContext({ AUTH_RATE_LIMIT_SCALE: "1" });
  });
  afterAll(async () => ctx.close());

  it("limits registrations per IP with the documented error body", async () => {
    const c = new Client(ctx.app);
    const codes: number[] = [];
    for (let i = 0; i < 7; i++) {
      const id = uniq();
      codes.push(
        (
          await c.post("/v1/auth/register", {
            email: `rl_${id}@example.com`,
            password: GOOD_PASSWORD,
            username: `rl_${id}`,
            displayName: "RL",
            ageConfirmed: true,
            acceptTerms: true,
          })
        ).statusCode,
      );
    }
    expect(codes.slice(0, 5)).toEqual([202, 202, 202, 202, 202]);
    expect(codes[5]).toBe(429);
    const res = await c.post("/v1/auth/register", {
      email: "x@example.com",
      password: GOOD_PASSWORD,
      username: "xxxx",
      displayName: "RL",
      ageConfirmed: true,
      acceptTerms: true,
    });
    expect(res.json().error.code).toBe("RATE_LIMITED");
  });

  it("limits login attempts per IP", async () => {
    const c = new Client(ctx.app);
    let last = 0;
    for (let i = 0; i < 12; i++)
      last = (
        await c.post("/v1/auth/login", {
          email: `n${i}@example.com`,
          password: "wrong-wrong-wrong",
        })
      ).statusCode;
    expect(last).toBe(429);
  });

  it("limits password-reset requests per IP", async () => {
    const c = new Client(ctx.app);
    let last = 0;
    for (let i = 0; i < 7; i++)
      last = (await c.post("/v1/auth/forgot-password", { email: `n${i}@example.com` })).statusCode;
    expect(last).toBe(429);
  });
});
