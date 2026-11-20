import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eligibleForDiscovery, reasonsFor, SCORE, scoreOf } from "../src/modules/meet/discovery";
import { cooldownUntil, dailyCap } from "../src/modules/meet/invitations";
import { maintainInvitations } from "../src/modules/meet/pair";
import { Client, type Ctx, GOOD_PASSWORD, makePerson, type Person } from "./client";
import { createTestContext, TEST_DATABASE_URL } from "./helpers";
import { discoverNames, names, seedPeople, setupProfile } from "./meet-helpers";

const d = TEST_DATABASE_URL ? describe : describe.skip;
const DAY = 86_400_000;

d("MEET: discovery, availability and invitations (integration)", () => {
  let ctx: Ctx;
  beforeAll(async () => {
    ctx = await createTestContext();
  });
  afterAll(async () => ctx.close());

  /** Pretend an account is older than 24 h (new accounts have a lower invitation cap). */
  const age = (p: Person) =>
    ctx.db.execute(
      sql`update users set created_at = now() - interval '3 days' where id = ${p.userId}`,
    );
  const invite = (from: Person, to: Person, body: Record<string, unknown> = {}) =>
    from.client.post("/v1/invitations", { username: to.username, ...body });
  const box = async (p: Person, b: string) =>
    (await p.client.get(`/v1/invitations?box=${b}`)).json().items as {
      id: string;
      person: { username: string };
      direction: string;
      note: string | null;
    }[];

  // ═══ Pure rules ════════════════════════════════════════════════════════
  describe("pure rules", () => {
    it("scores with a fixed, capped points table", () => {
      const base = {
        sharedInterests: 0,
        sharedLanguages: 0,
        mutuals: 0,
        topicMatches: 0,
        availableNow: false,
        openToMeeting: false,
        sameCountry: false,
        preferSameCountry: false,
        isNew: false,
      };
      expect(scoreOf(base)).toBe(0);
      expect(scoreOf({ ...base, sharedInterests: 2 })).toBe(2 * SCORE.sharedInterest);
      expect(scoreOf({ ...base, sharedInterests: 50 })).toBe(
        SCORE.sharedInterestCap * SCORE.sharedInterest,
      );
      expect(scoreOf({ ...base, sameCountry: true })).toBe(SCORE.sameCountry);
      expect(scoreOf({ ...base, sameCountry: true, preferSameCountry: true })).toBe(
        SCORE.sameCountryPreferred,
      );
    });
    it("every point has a reason", () => {
      const r = reasonsFor({
        sharedInterests: ["music"],
        sharedLanguages: ["sw"],
        mutuals: 2,
        topicMatches: [],
        availableNow: true,
        openToMeeting: true,
        openToGroups: false,
        sameCountry: false,
        isNew: false,
      });
      expect(r.map((x) => x.code)).toEqual([
        "available_now",
        "shared_interests",
        "shared_languages",
        "mutual_connections",
        "open_to_meeting",
      ]);
    });
    it("cooldowns: decline 30 d, expiry 7 d, cancel 24 h, none otherwise", () => {
      const t0 = new Date("2026-01-10T00:00:00Z");
      expect(cooldownUntil(null)).toBeNull();
      expect(cooldownUntil({ status: "declined", respondedAt: t0, expiresAt: t0 })?.getTime()).toBe(
        t0.getTime() + 30 * DAY,
      );
      expect(
        cooldownUntil({ status: "expired", respondedAt: null, expiresAt: t0 })?.getTime(),
      ).toBe(t0.getTime() + 7 * DAY);
      expect(
        cooldownUntil({ status: "cancelled", respondedAt: t0, expiresAt: t0 })?.getTime(),
      ).toBe(t0.getTime() + DAY);
      expect(cooldownUntil({ status: "accepted", respondedAt: t0, expiresAt: t0 })).toBeNull();
    });
    it("new accounts have a lower daily cap", () => {
      expect(dailyCap(DAY / 2)).toBeLessThan(dailyCap(2 * DAY));
    });
  });

  // ═══ Discovery ═════════════════════════════════════════════════════════
  describe("discovery queries", () => {
    let me: Person, a: Person, b: Person, c: Person, loner: Person;
    beforeAll(async () => {
      me = await makePerson(ctx);
      a = await makePerson(ctx); // music+travel+football, speaks sw: best match
      b = await makePerson(ctx); // music only
      c = await makePerson(ctx); // nothing in common
      loner = await makePerson(ctx);
      await setupProfile(me, {
        interests: ["music", "travel", "football"],
        primary: "en",
        languages: ["sw"],
      });
      await setupProfile(a, {
        interests: ["music", "travel", "football"],
        primary: "sw",
        languages: ["en"],
      });
      await setupProfile(b, { interests: ["music", "food"], primary: "fr" });
      await setupProfile(c, { interests: ["gaming"], primary: "ja" });
      await setupProfile(loner, {});
    });

    it("ranks by transparent points and explains every suggestion", async () => {
      const r = await discoverNames(me);
      const order = names(r);
      expect(order.indexOf(a.username)).toBeLessThan(order.indexOf(b.username));
      expect(order.indexOf(b.username)).toBeLessThan(order.indexOf(c.username));
      const ca = r.items.find((i) => i.username === a.username);
      expect(ca?.reasons.find((x) => x.code === "shared_interests")?.items).toEqual([
        "football",
        "music",
        "travel",
      ]);
      expect(ca?.reasons.some((x) => x.code === "shared_languages")).toBe(true);
      expect((ca as unknown as { sharedInterests: string[] }).sharedInterests).toHaveLength(3);
    });
    it("never returns yourself, and is deterministic between calls", async () => {
      const r1 = await discoverNames(me);
      const r2 = await discoverNames(me);
      expect(names(r1)).not.toContain(me.username);
      expect(names(r1)).toEqual(names(r2));
    });
    it("hides people you already follow unless asked", async () => {
      const f = await makePerson(ctx);
      await setupProfile(f, { interests: ["music"] });
      await me.client.post(`/v1/users/${f.username}/follow`);
      expect(names(await discoverNames(me))).not.toContain(f.username);
      const inc = await discoverNames(me, "includeFollowing=true");
      expect(names(inc)).toContain(f.username);
      expect(inc.items.find((i) => i.username === f.username)?.following).toBe(true);
    });
    it("filters by language, by interest and combines them", async () => {
      expect(names(await discoverNames(me, "language=fr"))).toEqual([b.username]);
      expect(names(await discoverNames(me, "interest=gaming"))).toEqual([c.username]);
      expect(names(await discoverNames(me, "interest=food&language=fr"))).toEqual([b.username]);
      expect(names(await discoverNames(me, "interest=food&language=sw"))).toEqual([]);
    });
    it("offers a friendly empty result, not an error", async () => {
      const r = await discoverNames(me, "interest=poetry&language=zu");
      expect(r.items).toEqual([]);
      expect(r.nextCursor).toBeNull();
    });
    it("uses mutual connections and says how many", async () => {
      const m = await makePerson(ctx);
      const t = await makePerson(ctx);
      await setupProfile(m, {});
      await setupProfile(t, { primary: "de" });
      await me.client.post(`/v1/users/${m.username}/follow`); // I follow m
      await m.client.post(`/v1/users/${t.username}/follow`); // m follows t
      const card = await findCard(me, t.username);
      expect(card?.reasons.find((x) => x.code === "mutual_connections")?.count).toBe(1);
    });
    it("a language preference reorders matches without exposing it", async () => {
      await me.client.patch("/v1/me/availability", { preferredLanguages: ["fr"] });
      const order = names(await discoverNames(me));
      expect(order.indexOf(b.username)).toBeLessThan(order.indexOf(c.username));
      const card = await findCard(me, b.username);
      expect(card?.reasons.some((x) => x.code === "shared_languages")).toBe(true);
      expect(JSON.stringify(card)).not.toContain("preferredLanguages");
      await me.client.patch("/v1/me/availability", { preferredLanguages: [] });
    });
    it("validates the query strictly", async () => {
      for (const q of [
        "limit=0",
        "limit=31",
        "interest=Not%20A%20Slug",
        "language=%21%21",
        "country=KEN",
        "unknown=1",
        "cursor=garbage",
      ]) {
        const res = await me.client.get(`/v1/discover?${q}`);
        expect(res.statusCode, q).toBe(400);
      }
    });
  });

  // ═══ Availability and consent ══════════════════════════════════════════
  describe("availability is opt-in", () => {
    it("is private by default: nothing shown, nothing matched", async () => {
      const viewer = await makePerson(ctx);
      const p = await makePerson(ctx);
      await setupProfile(viewer, { interests: ["music"] });
      await setupProfile(p, { interests: ["art"] });
      expect((await p.client.get("/v1/me/availability")).json().availability).toMatchObject({
        shared: false,
        openToMeeting: false,
        topics: [],
      });
      // They toggled things on but did NOT consent to share.
      await p.client.patch("/v1/me/availability", {
        openToMeeting: true,
        openToGroups: true,
        topics: ["music"],
      });
      const card = await findCard(viewer, p.username);
      expect(card?.availability).toBeNull();
      expect(card?.reasons.map((r) => r.code)).not.toContain("open_to_meeting");
      expect(card?.reasons.map((r) => r.code)).not.toContain("topic_match");
      expect(names(await discoverNames(viewer, "topic=music"))).not.toContain(p.username);
      expect(names(await discoverNames(viewer, "openToGroups=true"))).not.toContain(p.username);
      const prof = (await viewer.client.get(`/v1/users/${p.username}`)).json().profile;
      expect(prof.availability ?? null).toBeNull();
    });
    it("shows and uses availability once the person consents, then stops when consent is withdrawn", async () => {
      const viewer = await makePerson(ctx);
      const p = await makePerson(ctx);
      await setupProfile(viewer, { interests: ["music"] });
      await setupProfile(p, { interests: ["art"] });
      const on = await p.client.patch("/v1/me/availability", {
        shared: true,
        openToMeeting: true,
        openToGroups: true,
        topics: ["music"],
        availableNowMinutes: 60,
      });
      expect(on.statusCode).toBe(200);
      expect(on.json().availability.availableUntil).toBeTruthy();
      const card = await findCard(viewer, p.username);
      expect(card?.availability).toEqual({
        openToMeeting: true,
        openToGroups: true,
        topics: ["music"],
        availableNow: true,
      });
      const codes = card?.reasons.map((r) => r.code);
      expect(codes).toEqual(
        expect.arrayContaining([
          "available_now",
          "topic_match",
          "open_to_meeting",
          "open_to_groups",
        ]),
      );
      expect(names(await discoverNames(viewer, "topic=music"))).toContain(p.username);
      expect(names(await discoverNames(viewer, "availableNow=true"))).toContain(p.username);
      expect(names(await discoverNames(viewer, "openToGroups=true"))).toContain(p.username);
      expect(
        (await viewer.client.get(`/v1/users/${p.username}`)).json().profile.availability
          .availableNow,
      ).toBe(true);
      await p.client.patch("/v1/me/availability", { shared: false });
      const after = await findCard(viewer, p.username);
      expect(after?.availability).toBeNull();
      expect(names(await discoverNames(viewer, "availableNow=true"))).not.toContain(p.username);
      expect(
        (await p.client.get("/v1/me/availability")).json().availability.availableUntil,
      ).toBeNull();
    });
    it("'available now' switches itself off", async () => {
      const viewer = await makePerson(ctx);
      const p = await makePerson(ctx);
      await setupProfile(viewer, {});
      await p.client.patch("/v1/me/availability", { shared: true, availableNowMinutes: 30 });
      expect(names(await discoverNames(viewer, "availableNow=true"))).toContain(p.username);
      await ctx.db.execute(
        sql`update user_availability set available_until = now() - interval '1 minute' where user_id = ${p.userId}`,
      );
      expect(names(await discoverNames(viewer, "availableNow=true"))).not.toContain(p.username);
      expect(
        (await p.client.get("/v1/me/availability")).json().availability.availableUntil,
      ).toBeNull();
    });
    it("cannot say 'available now' without sharing, and validates topics", async () => {
      const p = await makePerson(ctx);
      expect(
        (await p.client.patch("/v1/me/availability", { availableNowMinutes: 60 })).statusCode,
      ).toBe(400);
      expect(
        (
          await p.client.patch("/v1/me/availability", {
            shared: true,
            topics: ["music", "art", "travel", "books"],
          })
        ).statusCode,
      ).toBe(400);
      expect(
        (await p.client.patch("/v1/me/availability", { shared: true, topics: ["not-a-topic"] }))
          .statusCode,
      ).toBe(400);
      expect(
        (await p.client.patch("/v1/me/availability", { availableNowMinutes: 45 })).statusCode,
      ).toBe(400);
    });
    it("no endpoint accepts coordinates or someone else's id", async () => {
      const p = await makePerson(ctx);
      const other = await makePerson(ctx);
      for (const body of [
        { latitude: 1.29, longitude: 36.8 },
        { lat: 1, lng: 2 },
        { userId: other.userId },
        { location: "x" },
      ])
        expect((await p.client.patch("/v1/me/availability", body)).statusCode).toBe(400);
      expect((await p.client.patch("/v1/me/preferences", { latitude: 1 })).statusCode).toBe(400);
    });
  });

  // ═══ Privacy enforcement ═══════════════════════════════════════════════
  describe("privacy in discovery", () => {
    it("hidden accounts never appear (but their profile link still works)", async () => {
      const viewer = await makePerson(ctx);
      const hidden = await makePerson(ctx, { prefs: { discoveryVisibility: "hidden" } });
      await setupProfile(viewer, { interests: ["music"] });
      await setupProfile(hidden, { interests: ["music"] });
      expect(names(await discoverNames(viewer))).not.toContain(hidden.username);
      expect(
        names(await discoverNames(viewer, "includeFollowing=true&interest=music")),
      ).not.toContain(hidden.username);
      expect((await viewer.client.get(`/v1/users/${hidden.username}`)).statusCode).toBe(200);
    });
    it("is not available to anonymous, unverified or unfinished accounts", async () => {
      expect((await new Client(ctx.app).get("/v1/discover")).statusCode).toBe(401);
      const unverified = await makePerson(ctx, { verify: false });
      expect((await unverified.client.get("/v1/discover")).statusCode).toBe(403);
      const unfinished = await makePerson(ctx, { onboard: false });
      const res = await unfinished.client.get("/v1/discover");
      expect(res.statusCode).toBe(403);
    });
    it("excludes unfinished, deleted and suspended accounts", async () => {
      const viewer = await makePerson(ctx);
      const unfinished = await makePerson(ctx, { onboard: false });
      const leaving = await makePerson(ctx);
      const suspended = await makePerson(ctx);
      await setupProfile(viewer, {});
      expect((await leaving.client.del("/v1/me", { password: GOOD_PASSWORD })).statusCode).toBe(
        204,
      );
      await ctx.db.execute(
        sql`update users set status = 'suspended' where id = ${suspended.userId}`,
      );
      const seen = names(await discoverNames(viewer, "includeFollowing=true"));
      for (const p of [unfinished, leaving, suspended]) expect(seen).not.toContain(p.username);
    });
    it("country is never revealed, or searchable, unless the person chose to share it", async () => {
      const viewer = await makePerson(ctx);
      const open = await makePerson(ctx, { prefs: { locationSharing: "country" } });
      const closed = await makePerson(ctx);
      await setupProfile(viewer, {});
      await setupProfile(open, { country: "KE" });
      await setupProfile(closed, { country: "KE" });
      const r = await discoverNames(viewer, "country=KE");
      expect(names(r)).toContain(open.username);
      expect(names(r)).not.toContain(closed.username);
      expect((await findCard(viewer, closed.username))?.countryCode).toBeNull();
      expect((await findCard(viewer, open.username))?.countryCode).toBe("KE");
    });
    it("same-country matching needs both people to show their country", async () => {
      const viewer = await makePerson(ctx, { prefs: { locationSharing: "country" } });
      const near = await makePerson(ctx, { prefs: { locationSharing: "country" } });
      const quiet = await makePerson(ctx);
      await setupProfile(viewer, { country: "NG" });
      await setupProfile(near, { country: "NG" });
      await setupProfile(quiet, { country: "NG" });
      const nearCard = await findCard(viewer, near.username);
      expect(nearCard).toBeDefined();
      expect(nearCard?.reasons.map((x) => x.code)).toContain("same_country");
      const quietCard = await findCard(viewer, quiet.username);
      expect(quietCard).toBeDefined();
      expect(quietCard?.reasons.map((x) => x.code)).not.toContain("same_country");
      // A viewer who hides their own country gets no country signal at all.
      await viewer.client.patch("/v1/me/preferences", { locationSharing: "off" });
      const after = await findCard(viewer, near.username);
      expect(after).toBeDefined();
      expect(after?.reasons.map((x) => x.code)).not.toContain("same_country");
    });
    it("only reveals followers-only profiles to approved followers", async () => {
      const viewer = await makePerson(ctx);
      const priv = await makePerson(ctx, { prefs: { profileVisibility: "followers" } });
      await setupProfile(viewer, { interests: ["music"] });
      await setupProfile(priv, { interests: ["music"], bio: "private bio" });
      expect(names(await discoverNames(viewer, "includeFollowing=true"))).not.toContain(
        priv.username,
      );
      await viewer.client.post(`/v1/users/${priv.username}/follow`); // pending request
      expect(names(await discoverNames(viewer, "includeFollowing=true"))).not.toContain(
        priv.username,
      );
      await priv.client.post(`/v1/me/follow-requests/${viewer.username}/accept`);
      expect(names(await discoverNames(viewer, "includeFollowing=true"))).toContain(priv.username);
    });

    it("SQL and the written rule agree for every combination (eligibility matrix)", async () => {
      const viewer = await makePerson(ctx);
      await setupProfile(viewer, {});
      type Case = { p: Person; facts: Parameters<typeof eligibleForDiscovery>[0] };
      const cases: Case[] = [];
      for (const vis of ["public", "members", "followers"] as const)
        for (const disc of ["everyone", "hidden"] as const)
          for (const follow of [null, "active", "pending"] as const)
            for (const block of [null, "viewer", "target"] as const) {
              const p = await makePerson(ctx, {
                prefs: { profileVisibility: vis, discoveryVisibility: disc },
              });
              await setupProfile(p, {});
              if (follow)
                await ctx.db.execute(
                  sql`insert into follows (follower_id, followee_id, status) values (${viewer.userId}, ${p.userId}, ${follow})`,
                );
              if (block === "viewer")
                await ctx.db.execute(
                  sql`insert into blocks (blocker_id, blocked_id) values (${viewer.userId}, ${p.userId})`,
                );
              if (block === "target")
                await ctx.db.execute(
                  sql`insert into blocks (blocker_id, blocked_id) values (${p.userId}, ${viewer.userId})`,
                );
              cases.push({
                p,
                facts: {
                  accountActive: true,
                  onboardingCompleted: true,
                  discoveryVisible: disc === "everyone",
                  profileVisibility: vis,
                  isSelf: false,
                  viewerFollowsActive: follow === "active",
                  viewerFollowsAny: follow !== null,
                  blockedEitherWay: block !== null,
                  includeFollowing: false,
                },
              });
            }
      const lists = {
        default: new Set(
          names(await discoverNames(viewer, "limit=30")).concat(await pageAll(viewer, "")),
        ),
        incl: new Set(await pageAll(viewer, "includeFollowing=true")),
      };
      for (const { p, facts } of cases) {
        expect(lists.default.has(p.username), `default ${JSON.stringify(facts)}`).toBe(
          eligibleForDiscovery(facts),
        );
        expect(lists.incl.has(p.username), `includeFollowing ${JSON.stringify(facts)}`).toBe(
          eligibleForDiscovery({ ...facts, includeFollowing: true }),
        );
      }
      expect(cases.length).toBe(54);
    }, 120_000);
  });

  async function findCard(p: Person, username: string) {
    let cursor: string | null = null;
    for (let i = 0; i < 100; i++) {
      const r: Awaited<ReturnType<typeof discoverNames>> = await discoverNames(
        p,
        `limit=30${cursor ? `&cursor=${cursor}` : ""}`,
      );
      const hit = r.items.find((x) => x.username === username);
      if (hit) return hit;
      if (!r.nextCursor) return undefined;
      cursor = r.nextCursor;
    }
    return undefined;
  }

  async function pageAll(p: Person, qs: string): Promise<string[]> {
    const out: string[] = [];
    let cursor: string | null = null;
    for (let i = 0; i < 100; i++) {
      const r: { items: { username: string }[]; nextCursor: string | null } = await discoverNames(
        p,
        `limit=30${qs ? `&${qs}` : ""}${cursor ? `&cursor=${cursor}` : ""}`,
      );
      out.push(...names(r));
      if (!r.nextCursor) break;
      cursor = r.nextCursor;
    }
    return out;
  }

  // ═══ Blocking ══════════════════════════════════════════════════════════
  describe("blocking", () => {
    it("removes people from each other's discovery, in both directions", async () => {
      const x = await makePerson(ctx);
      const y = await makePerson(ctx);
      await setupProfile(x, { interests: ["music"] });
      await setupProfile(y, { interests: ["music"] });
      expect(names(await discoverNames(x))).toContain(y.username);
      await x.client.post(`/v1/users/${y.username}/block`);
      expect(names(await discoverNames(x, "includeFollowing=true"))).not.toContain(y.username);
      expect(names(await discoverNames(y, "includeFollowing=true"))).not.toContain(x.username);
      await x.client.del(`/v1/users/${y.username}/block`);
      expect(names(await discoverNames(y))).toContain(x.username);
    });
    it("blocked people don't count as mutual connections", async () => {
      const v = await makePerson(ctx);
      const m = await makePerson(ctx);
      const t = await makePerson(ctx);
      await Promise.all([v, m, t].map((p) => setupProfile(p, {})));
      await v.client.post(`/v1/users/${m.username}/follow`);
      await m.client.post(`/v1/users/${t.username}/follow`);
      const before = await findCard(v, t.username);
      expect(before?.reasons.some((r) => r.code === "mutual_connections")).toBe(true);
      await ctx.db.execute(
        sql`insert into blocks (blocker_id, blocked_id) values (${m.userId}, ${v.userId})`,
      );
      const after = await findCard(v, t.username);
      expect(after?.reasons.some((r) => r.code === "mutual_connections")).toBe(false);
    });
  });

  // ═══ Invitations ═══════════════════════════════════════════════════════
  describe("invitations: lifecycle", () => {
    it("send → received → accept, visible to both sides, with a note", async () => {
      const s = await makePerson(ctx);
      const r = await makePerson(ctx);
      const res = await invite(s, r, { note: "Hi! Fellow music fan.", topic: "music" });
      expect(res.statusCode, res.body).toBe(201);
      const inv = res.json().invitation;
      expect(inv).toMatchObject({
        status: "pending",
        direction: "sent",
        note: "Hi! Fellow music fan.",
        topic: "music",
      });
      expect(inv.person.username).toBe(r.username);
      expect((await box(r, "received"))[0]).toMatchObject({ id: inv.id, direction: "received" });
      expect((await r.client.get("/v1/invitations/summary")).json().received).toBe(1);
      expect((await box(s, "sent")).map((i) => i.id)).toEqual([inv.id]);
      expect((await r.client.post(`/v1/invitations/${inv.id}/accept`)).statusCode).toBe(204);
      expect(await box(r, "received")).toEqual([]);
      expect((await box(s, "accepted")).map((i) => i.person.username)).toEqual([r.username]);
      expect((await box(r, "accepted")).map((i) => i.person.username)).toEqual([s.username]);
      expect((await r.client.get("/v1/invitations/summary")).json().received).toBe(0);
      // It cannot be answered twice.
      expect((await r.client.post(`/v1/invitations/${inv.id}/accept`)).statusCode).toBe(409);
      expect((await r.client.post(`/v1/invitations/${inv.id}/decline`)).statusCode).toBe(409);
    });
    it("decline removes it from the sender's list and starts a 30-day cooldown", async () => {
      const s = await makePerson(ctx);
      const r = await makePerson(ctx);
      const id = (await invite(s, r)).json().invitation.id;
      expect((await r.client.post(`/v1/invitations/${id}/decline`)).statusCode).toBe(204);
      expect(await box(s, "sent")).toEqual([]);
      const again = await invite(s, r);
      expect(again.statusCode).toBe(403);
      expect(again.json().error.message).not.toMatch(/declin/i); // the sender isn't told why in detail
      await ctx.db.execute(
        sql`update invitations set responded_at = now() - interval '31 days' where id = ${id}`,
      );
      expect((await invite(s, r)).statusCode).toBe(201);
    });
    it("cancel by the sender, with a short cooldown", async () => {
      const s = await makePerson(ctx);
      const r = await makePerson(ctx);
      const id = (await invite(s, r)).json().invitation.id;
      expect((await s.client.post(`/v1/invitations/${id}/cancel`)).statusCode).toBe(204);
      expect(await box(r, "received")).toEqual([]);
      expect((await invite(s, r)).statusCode).toBe(403);
      await ctx.db.execute(
        sql`update invitations set responded_at = now() - interval '25 hours' where id = ${id}`,
      );
      expect((await invite(s, r)).statusCode).toBe(201);
    });
    it("invitations expire after 7 days", async () => {
      const s = await makePerson(ctx);
      const r = await makePerson(ctx);
      const id = (await invite(s, r)).json().invitation.id;
      const created = (
        await ctx.db.execute<{ d: number }>(
          sql`select extract(epoch from expires_at - created_at)/86400 as d from invitations where id = ${id}`,
        )
      ).rows[0];
      expect(Math.round(Number(created?.d))).toBe(7);
      await ctx.db.execute(
        sql`update invitations set expires_at = now() - interval '1 minute' where id = ${id}`,
      );
      expect(await box(r, "received")).toEqual([]);
      expect((await r.client.get("/v1/invitations/summary")).json().received).toBe(0);
      expect((await r.client.post(`/v1/invitations/${id}/accept`)).statusCode).toBe(409);
      // The sender must wait a week after expiry, not spam renewals.
      expect((await invite(s, r)).statusCode).toBe(403);
      await ctx.db.execute(
        sql`update invitations set expires_at = now() - interval '8 days' where id = ${id}`,
      );
      expect((await invite(s, r)).statusCode).toBe(201);
    });
    it("maintenance expires overdue rows and prunes old closed ones", async () => {
      const s = await makePerson(ctx);
      const r = await makePerson(ctx);
      const r2 = await makePerson(ctx);
      const id = (await invite(s, r)).json().invitation.id;
      const old = (await invite(s, r2)).json().invitation.id;
      await ctx.db.execute(
        sql`update invitations set expires_at = now() - interval '1 hour' where id = ${id}`,
      );
      await ctx.db.execute(
        sql`update invitations set status = 'declined', updated_at = now() - interval '100 days' where id = ${old}`,
      );
      const m = await maintainInvitations(ctx.db);
      expect(m.expired).toBeGreaterThanOrEqual(1);
      expect(m.deleted).toBeGreaterThanOrEqual(1);
      const st = (
        await ctx.db.execute<{ status: string }>(
          sql`select status from invitations where id = ${id}`,
        )
      ).rows[0];
      expect(st?.status).toBe("expired");
    });
    it("shows a live invitation on the profile so the right button appears", async () => {
      const s = await makePerson(ctx);
      const r = await makePerson(ctx);
      const id = (await invite(s, r)).json().invitation.id;
      expect(
        (await s.client.get(`/v1/users/${r.username}`)).json().profile.relationship.invitation,
      ).toEqual({ id, direction: "sent" });
      expect(
        (await r.client.get(`/v1/users/${s.username}`)).json().profile.relationship.invitation,
      ).toEqual({ id, direction: "received" });
    });
  });

  describe("invitations: duplicates", () => {
    it("rejects a second invitation to the same person", async () => {
      const s = await makePerson(ctx);
      const r = await makePerson(ctx);
      expect((await invite(s, r)).statusCode).toBe(201);
      const dup = await invite(s, r);
      expect(dup.statusCode).toBe(409);
      expect(dup.json().error.code).toBe("CONFLICT");
    });
    it("rejects the reverse invitation while one is pending", async () => {
      const s = await makePerson(ctx);
      const r = await makePerson(ctx);
      await invite(s, r);
      const rev = await invite(r, s);
      expect(rev.statusCode).toBe(409);
      expect(rev.json().error.message).toMatch(/already invited you/);
    });
    it("holds under concurrency: five parallel identical sends create exactly one", async () => {
      const s = await makePerson(ctx);
      const r = await makePerson(ctx);
      const res = await Promise.all(Array.from({ length: 5 }, () => invite(s, r)));
      expect(res.filter((x) => x.statusCode === 201)).toHaveLength(1);
      expect(res.filter((x) => x.statusCode === 409)).toHaveLength(4);
      const n = (
        await ctx.db.execute<{ n: number }>(
          sql`select count(*)::int as n from invitations where sender_id = ${s.userId} and recipient_id = ${r.userId}`,
        )
      ).rows[0];
      expect(n?.n).toBe(1);
    });
    it("holds when both people invite each other at the same moment", async () => {
      const s = await makePerson(ctx);
      const r = await makePerson(ctx);
      const res = await Promise.all([invite(s, r), invite(r, s)]);
      expect(res.map((x) => x.statusCode).sort()).toEqual([201, 409]);
    });
    it("the database itself refuses duplicate live invitations", async () => {
      const s = await makePerson(ctx);
      const r = await makePerson(ctx);
      await invite(s, r);
      await expect(
        ctx.db.execute(
          sql`insert into invitations (sender_id, recipient_id, expires_at) values (${r.userId}, ${s.userId}, now() + interval '1 day')`,
        ),
      ).rejects.toThrow();
    });
  });

  describe("invitations: authorization", () => {
    it("only the recipient may accept or decline; only the sender may cancel; others see nothing", async () => {
      const s = await makePerson(ctx);
      const r = await makePerson(ctx);
      const x = await makePerson(ctx);
      const id = (await invite(s, r)).json().invitation.id;
      for (const [who, action] of [
        [s, "accept"],
        [s, "decline"],
        [r, "cancel"],
        [x, "accept"],
        [x, "decline"],
        [x, "cancel"],
      ] as const) {
        const res = await who.client.post(`/v1/invitations/${id}/${action}`);
        expect(res.statusCode, `${action}`).toBe(404);
      }
      expect(await box(x, "received")).toEqual([]);
      expect(await box(x, "sent")).toEqual([]);
      // Still pending after all of that.
      expect(await box(r, "received")).toHaveLength(1);
    });
    it("unknown or malformed ids look the same as someone else's", async () => {
      const r = await makePerson(ctx);
      expect(
        (await r.client.post("/v1/invitations/00000000-0000-4000-8000-000000000000/accept"))
          .statusCode,
      ).toBe(404);
      expect((await r.client.post("/v1/invitations/not-a-uuid/accept")).statusCode).toBe(400);
    });
    it("requires a signed-in, verified account", async () => {
      const anon = new Client(ctx.app);
      expect((await anon.post("/v1/invitations", { username: "x_yz" })).statusCode).toBe(401);
      expect((await anon.get("/v1/invitations")).statusCode).toBe(401);
      expect(
        (await anon.post("/v1/invitations/00000000-0000-4000-8000-000000000000/accept")).statusCode,
      ).toBe(401);
      const u = await makePerson(ctx, { verify: false });
      const r = await makePerson(ctx);
      expect((await invite(u, r)).statusCode).toBe(403);
      const unfinished = await makePerson(ctx, { onboard: false });
      expect((await invite(unfinished, r)).statusCode).toBe(403);
    });
    it("is blocked by the recipient's invitation preference", async () => {
      const s = await makePerson(ctx);
      const nobody = await makePerson(ctx, { prefs: { whoCanInvite: "nobody" } });
      const picky = await makePerson(ctx, { prefs: { whoCanInvite: "following" } });
      expect((await invite(s, nobody)).statusCode).toBe(403);
      expect((await invite(s, picky)).statusCode).toBe(403);
      await picky.client.post(`/v1/users/${s.username}/follow`); // picky follows s → s may now invite picky
      expect((await invite(s, picky)).statusCode).toBe(201);
    });
    it("rejects mass-assignment, self-invites and strangers", async () => {
      const s = await makePerson(ctx);
      const r = await makePerson(ctx);
      expect((await invite(s, r, { senderId: r.userId })).statusCode).toBe(400);
      expect((await invite(s, r, { status: "accepted" })).statusCode).toBe(400);
      expect((await s.client.post("/v1/invitations", { username: s.username })).statusCode).toBe(
        400,
      );
      expect((await s.client.post("/v1/invitations", { username: "nobody_here" })).statusCode).toBe(
        404,
      );
    });
    it("validates notes and topics", async () => {
      const s = await makePerson(ctx);
      const r = await makePerson(ctx);
      for (const note of [
        "a".repeat(141),
        "see https://spam.example",
        "visit www.spam.co",
        "buy at shop.com",
        "zero​width",
        "bidi‮evil",
      ])
        expect((await invite(s, r, { note })).statusCode, note).toBe(400);
      expect((await invite(s, r, { topic: "not-a-topic" })).statusCode).toBe(400);
      expect((await invite(s, r, { note: "a".repeat(140) })).statusCode).toBe(201);
    });
    it("looks the same for hidden, unfinished and deleted people as for a typo", async () => {
      const s = await makePerson(ctx);
      const unfinished = await makePerson(ctx, { onboard: false });
      const leaving = await makePerson(ctx);
      await leaving.client.del("/v1/me", { password: GOOD_PASSWORD });
      for (const t of [unfinished, leaving]) {
        const res = await invite(s, t);
        expect(res.statusCode).toBe(404);
      }
      // Hidden from discovery is still reachable by link, and so is invitable.
      const hidden = await makePerson(ctx, { prefs: { discoveryVisibility: "hidden" } });
      expect((await invite(s, hidden)).statusCode).toBe(201);
    });
  });

  describe("invitations: blocking", () => {
    it("a blocked person cannot invite, and can't tell they're blocked", async () => {
      const s = await makePerson(ctx);
      const r = await makePerson(ctx);
      await r.client.post(`/v1/users/${s.username}/block`);
      const res = await invite(s, r);
      expect(res.statusCode).toBe(404);
      const typo = await invite(s, { ...r, username: "no_such_person" } as Person);
      expect(res.json().error.message).toBe(typo.json().error.message);
      // And you can't invite someone you blocked.
      expect((await invite(r, s)).statusCode).toBe(404);
    });
    it("blocking cancels a pending invitation and hides accepted ones", async () => {
      const s = await makePerson(ctx);
      const r = await makePerson(ctx);
      const id = (await invite(s, r)).json().invitation.id;
      await r.client.post(`/v1/users/${s.username}/block`);
      expect(await box(r, "received")).toEqual([]);
      expect(await box(s, "sent")).toEqual([]);
      expect((await r.client.post(`/v1/invitations/${id}/accept`)).statusCode).toBe(404);
      // Accepted history disappears for both once blocked.
      const a = await makePerson(ctx);
      const b = await makePerson(ctx);
      const id2 = (await invite(a, b)).json().invitation.id;
      await b.client.post(`/v1/invitations/${id2}/accept`);
      expect(await box(a, "accepted")).toHaveLength(1);
      await a.client.post(`/v1/users/${b.username}/block`);
      expect(await box(a, "accepted")).toEqual([]);
      expect(await box(b, "accepted")).toEqual([]);
    });
    it("an invitation sent before a block can't be accepted afterwards", async () => {
      const s = await makePerson(ctx);
      const r = await makePerson(ctx);
      const id = (await invite(s, r)).json().invitation.id;
      // Simulate a block created by another path that didn't cancel the row.
      await ctx.db.execute(
        sql`insert into blocks (blocker_id, blocked_id) values (${s.userId}, ${r.userId})`,
      );
      expect((await r.client.post(`/v1/invitations/${id}/accept`)).statusCode).toBe(404);
    });
  });

  describe("invitations: harassment protection", () => {
    it("limits brand-new accounts to 5 invitations a day", async () => {
      const s = await makePerson(ctx);
      const targets = await Promise.all(Array.from({ length: 6 }, () => makePerson(ctx)));
      const codes: number[] = [];
      for (const t of targets) codes.push((await invite(s, t)).statusCode);
      expect(codes).toEqual([201, 201, 201, 201, 201, 429]);
    });
    it("limits established accounts to 10 invitations waiting for an answer", async () => {
      const s = await makePerson(ctx);
      await age(s);
      const targets = await Promise.all(Array.from({ length: 11 }, () => makePerson(ctx)));
      const codes: number[] = [];
      for (const t of targets) codes.push((await invite(s, t)).statusCode);
      expect(codes.slice(0, 10).every((c) => c === 201)).toBe(true);
      expect(codes[10]).toBe(429);
      // Cancelling one frees a slot.
      const mine = await box(s, "sent");
      await s.client.post(`/v1/invitations/${mine[0]?.id}/cancel`);
      expect((await invite(s, targets[10] as Person)).statusCode).toBe(201);
    });
    it("pauses someone whose invitations keep being declined", async () => {
      const s = await makePerson(ctx);
      await age(s);
      const targets = await Promise.all(Array.from({ length: 6 }, () => makePerson(ctx)));
      for (const t of targets.slice(0, 5)) {
        const id = (await invite(s, t)).json().invitation.id;
        await t.client.post(`/v1/invitations/${id}/decline`);
      }
      const res = await invite(s, targets[5] as Person);
      expect(res.statusCode).toBe(429);
      expect(res.json().error.code).toBe("RATE_LIMITED");
      // After the window passes, they may try again.
      await ctx.db.execute(
        sql`update invitations set responded_at = now() - interval '8 days' where sender_id = ${s.userId}`,
      );
      expect((await invite(s, targets[5] as Person)).statusCode).toBe(201);
    });
    it("has route-level rate limits too", async () => {
      const strict = await createTestContext({ AUTH_RATE_LIMIT_SCALE: "1" });
      try {
        const s = await makePerson(strict);
        const r = await makePerson(strict);
        const codes: number[] = [];
        for (let i = 0; i < 70; i++) codes.push((await s.client.get("/v1/discover")).statusCode);
        expect(codes.slice(0, 60).every((c) => c === 200)).toBe(true);
        expect(codes.slice(60).every((c) => c === 429)).toBe(true);
        void r;
      } finally {
        await strict.close();
      }
    }, 60_000);
  });

  // ═══ Pagination ════════════════════════════════════════════════════════
  describe("pagination", () => {
    it("pages discovery without gaps or duplicates and stops cleanly", async () => {
      const viewer = await makePerson(ctx);
      await setupProfile(viewer, { interests: ["music", "art", "travel"], languages: ["sw"] });
      const seeded = await seedPeople(ctx, 75, "pg");
      const all = await pageAll(viewer, "");
      const mine = all.filter((n) => n.startsWith("pg"));
      expect(new Set(all).size).toBe(all.length); // no duplicates
      expect(mine).toHaveLength(seeded.length); // none missing
      // Page size is respected and capped.
      const first = await discoverNames(viewer, "limit=10");
      expect(first.items).toHaveLength(10);
      expect(first.nextCursor).toBeTruthy();
      // Order is score-descending and stable across pages.
      const p1 = await discoverNames(viewer, "limit=10");
      expect(names(p1)).toEqual(names(first));
    }, 60_000);
    it("pages with filters and rejects a tampered cursor", async () => {
      const viewer = await makePerson(ctx);
      await setupProfile(viewer, {});
      const some = await pageAll(viewer, "interest=music");
      expect(new Set(some).size).toBe(some.length);
      const bad = Buffer.from(JSON.stringify({ s: "x", id: "1" })).toString("base64url");
      expect((await viewer.client.get(`/v1/discover?cursor=${bad}`)).statusCode).toBe(400);
    }, 60_000);
    it("pages invitations without gaps", async () => {
      const r = await makePerson(ctx);
      const seeded = await seedPeople(ctx, 45, "iv");
      await ctx.db.execute(sql`
        insert into invitations (sender_id, recipient_id, created_at, expires_at)
        select p.user_id, ${r.userId}, now() - make_interval(mins => row_number() over ()::int), now() + interval '5 days'
        from profiles p where p.handle like 'iv%'`);
      const seen: string[] = [];
      let cursor = "";
      for (let i = 0; i < 10; i++) {
        const res = await r.client.get(
          `/v1/invitations?box=received&limit=20${cursor ? `&cursor=${cursor}` : ""}`,
        );
        const j = res.json() as { items: { id: string }[]; nextCursor: string | null };
        seen.push(...j.items.map((x) => x.id));
        if (!j.nextCursor) break;
        cursor = j.nextCursor;
      }
      expect(seen).toHaveLength(seeded.length);
      expect(new Set(seen).size).toBe(seen.length);
      expect((await r.client.get("/v1/invitations/summary")).json().received).toBe(45);
      expect((await r.client.get("/v1/invitations?box=nope")).statusCode).toBe(400);
    }, 60_000);
  });

  // ═══ Performance ═══════════════════════════════════════════════════════
  describe("performance", () => {
    it("discovery over 10,000 people answers quickly (measured)", async () => {
      const viewer = await makePerson(ctx);
      await setupProfile(viewer, {
        interests: ["music", "travel", "football", "food"],
        languages: ["sw", "fr"],
      });
      await seedPeople(ctx, 10_000, "pf");
      await ctx.db.execute(sql`analyze`);
      const time = async (qs: string) => {
        const t0 = performance.now();
        const r = await discoverNames(viewer, qs);
        expect(r.items.length).toBeGreaterThan(0);
        return performance.now() - t0;
      };
      const samples: Record<string, number[]> = { plain: [], filtered: [], page3: [] };
      let cursor = "";
      for (let i = 0; i < 12; i++) {
        samples.plain?.push(await time("limit=20"));
        samples.filtered?.push(await time("limit=20&interest=music&language=sw"));
        if (i === 0) cursor = (await discoverNames(viewer, "limit=20")).nextCursor ?? "";
        samples.page3?.push(await time(`limit=20&cursor=${cursor}`));
      }
      const p = (a: number[], q: number) =>
        [...a].sort((x, y) => x - y)[Math.floor(a.length * q)] as number;
      const report = Object.fromEntries(
        Object.entries(samples).map(([k, v]) => [
          k,
          { p50: Math.round(p(v, 0.5)), max: Math.round(Math.max(...v)) },
        ]),
      );
      console.log("discovery latency (ms) @10k people:", JSON.stringify(report));
      // Generous ceiling so a slow CI box doesn't flake; the logged numbers are the real result.
      for (const v of Object.values(samples)) expect(p(v, 0.5)).toBeLessThan(1500);
    }, 240_000);
  });
});

// Keep the unused-import linter honest about helpers used only in some branches.
void GOOD_PASSWORD;
