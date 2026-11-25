import type {
  CommunitiesPage,
  CommunityDto,
  CommunityMembersPage,
  ModLogPage,
  PostDto,
} from "@veya/shared";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { releaseOwnedCommunities } from "../src/modules/community/maintenance";
import { Client, type Ctx, makePerson, type Person, uniq } from "./client";
import { createTestContext, TEST_DATABASE_URL } from "./helpers";
import { wav } from "./media-fixtures";
import { cid } from "./talk-helpers";

const d = TEST_DATABASE_URL ? describe : describe.skip;

d("COMMUNITIES: access, membership, moderation roles and discussions (integration)", () => {
  let ctx: Ctx;
  const anon = () => new Client(ctx.app);
  beforeAll(async () => {
    ctx = await createTestContext();
  });
  afterAll(async () => {
    await ctx.close();
  });

  const make = async (
    owner: Person,
    o: Partial<{
      access: "public" | "private";
      kind: "community" | "space";
      topics: string[];
      rules: { title: string; body: string }[];
    }> = {},
  ) => {
    const slug = `c-${uniq()}`.toLowerCase();
    const r = await owner.client.post("/v1/communities", {
      slug,
      name: `Community ${slug}`,
      description: "A place to talk",
      ...o,
    });
    expect(r.statusCode, r.body).toBe(201);
    return { slug, dto: r.json().community as CommunityDto };
  };
  const get = async (c: Client, slug: string) => {
    const r = await c.get(`/v1/communities/${slug}`);
    expect(r.statusCode, r.body).toBe(200);
    return r.json().community as CommunityDto;
  };
  const join = (p: Person, slug: string) => p.client.post(`/v1/communities/${slug}/join`);
  const post = async (p: Person, slug: string, body: string) => {
    const r = await p.client.post("/v1/posts", {
      body,
      audience: "public",
      clientId: cid(),
      community: slug,
    });
    return r;
  };
  const discussions = async (c: Client, slug: string) =>
    (await c.get(`/v1/posts?scope=community&community=${slug}`)).json().posts as PostDto[];
  const members = async (c: Client, slug: string, view = "members") => {
    const r = await c.get(`/v1/communities/${slug}/members?view=${view}`);
    return { status: r.statusCode, page: r.json() as CommunityMembersPage };
  };
  const roleOf = async (slug: string, u: Person) =>
    (
      await ctx.db.execute<{ role: string; status: string }>(sql`
        select m.role, m.status from community_members m join communities c on c.id = m.community_id
        where c.slug = ${slug} and m.user_id = ${u.userId}`)
    ).rows[0];

  describe("creating", () => {
    it("makes the creator the owner and validates the address and size limits", async () => {
      const a = await makePerson(ctx);
      const { slug, dto } = await make(a, {
        topics: ["Music", "music", "jazz"],
        rules: [{ title: "Be kind", body: "Always" }],
      });
      expect(dto.me).toMatchObject({ role: "owner", status: "active" });
      expect(dto.topics).toEqual(["jazz", "music"]);
      expect(dto.memberCount).toBe(1);
      expect(dto.canModerate && dto.canPost && dto.canView).toBe(true);
      expect(dto.rules).toEqual([{ title: "Be kind", body: "Always" }]);
      expect(dto.maxMembers).toBe(2000);
      const space = await make(a, { kind: "space" });
      expect(space.dto.maxMembers).toBe(100);

      const bad = (b: Record<string, unknown>) =>
        a.client.post("/v1/communities", { name: "Name here", ...b });
      expect((await bad({ slug: "ab" })).statusCode).toBe(400);
      expect((await bad({ slug: "Has Space" })).statusCode).toBe(400);
      expect((await bad({ slug: "admin" })).statusCode).toBe(409);
      expect((await bad({ slug, name: "Another" })).statusCode).toBe(409);
      expect((await bad({ slug: `t-${uniq()}`, topics: ["a b"] })).statusCode).toBe(400);
      expect(
        (await bad({ slug: `t-${uniq()}`, topics: ["aa", "bb", "cc", "dd", "ee", "ff"] }))
          .statusCode,
      ).toBe(400);
      expect((await bad({ slug: `t-${uniq()}`, unexpected: 1 })).statusCode).toBe(400);
    });

    it("needs a signed-in, verified person and limits how many are created per day", async () => {
      expect(
        (await anon().post("/v1/communities", { slug: "anon-comm", name: "Anon" })).statusCode,
      ).toBe(401);
      const unverified = await makePerson(ctx, { verify: false });
      expect(
        (
          await unverified.client.post("/v1/communities", {
            slug: `u-${uniq()}`,
            name: "Nope here",
          })
        ).statusCode,
      ).toBe(403);
      const busy = await makePerson(ctx);
      for (let i = 0; i < 3; i++) await make(busy);
      const r = await busy.client.post("/v1/communities", {
        slug: `x-${uniq()}`,
        name: "One too many",
      });
      expect(r.statusCode).toBe(429);
    });
  });

  describe("public communities", () => {
    it("anyone can read; only members can post, reply or see the people", async () => {
      const owner = await makePerson(ctx);
      const { slug } = await make(owner, {
        topics: ["philosophy"],
        rules: [{ title: "Be kind", body: "" }],
      });
      const guest = await makePerson(ctx);
      const seen = await get(anon(), slug);
      expect(seen).toMatchObject({
        canView: true,
        canPost: false,
        canModerate: false,
        memberCount: 1,
      });
      expect(seen.rules).toHaveLength(1);

      const first = await post(owner, slug, "What is a good conversation?");
      expect(first.statusCode, first.body).toBe(201);
      const p = first.json().post as PostDto;
      expect(p.community?.slug).toBe(slug);
      expect(p.audience).toBeNull(); // community posts never claim a personal audience
      expect((await discussions(anon(), slug)).map((x) => x.id)).toEqual([p.id]);
      expect((await anon().get(`/v1/posts/${p.id}`)).statusCode).toBe(200);

      // A non-member can read but not join in.
      expect((await post(guest, slug, "hello")).statusCode).toBe(403);
      const view = (await guest.client.get(`/v1/posts/${p.id}`)).json().post as PostDto;
      expect(view.canReply).toBe(false);
      expect(
        (await guest.client.post(`/v1/posts/${p.id}/replies`, { body: "hi", clientId: cid() }))
          .statusCode,
      ).toBe(403);
      expect((await members(guest.client, slug)).status).toBe(403);

      expect((await join(guest, slug)).statusCode).toBe(200);
      expect((await get(guest.client, slug)).me.status).toBe("active");
      expect((await post(guest, slug, "hello everyone")).statusCode).toBe(201);
      expect(
        (await guest.client.post(`/v1/posts/${p.id}/replies`, { body: "my take", clientId: cid() }))
          .statusCode,
      ).toBe(201);
      expect((await members(guest.client, slug)).page.items.map((m) => m.username).sort()).toEqual(
        [guest.username, owner.username].sort(),
      );

      // Leaving ends the right to post.
      expect((await guest.client.post(`/v1/communities/${slug}/leave`)).statusCode).toBe(204);
      expect((await post(guest, slug, "again")).statusCode).toBe(403);
      expect((await get(guest.client, slug)).memberCount).toBe(1);
    });

    it("community posts never leak into personal feeds, profiles, search, discovery or reposts", async () => {
      const owner = await makePerson(ctx);
      const { slug } = await make(owner);
      const word = `uniqueword${uniq()}`;
      const p = (await (await post(owner, slug, `Discussing ${word} #commtag${word}`)).json()
        .post) as PostDto;
      const feed = async (c: Client, q: string) =>
        ((await c.get(`/v1/posts?${q}`)).json().posts as PostDto[]).map((x) => x.id);
      expect(await feed(anon(), "scope=latest")).not.toContain(p.id);
      expect(await feed(anon(), `scope=user&username=${owner.username}`)).not.toContain(p.id);
      expect(await feed(owner.client, "scope=mine")).not.toContain(p.id);
      expect(await feed(owner.client, "scope=following")).not.toContain(p.id);
      const found = (await anon().get(`/v1/search?q=${word}&type=posts`)).json();
      expect(found.posts).toEqual([]);
      const ranked = (await owner.client.get("/v1/discover/feed")).json();
      expect(ranked.items.map((i: { post: PostDto }) => i.post.id)).not.toContain(p.id);
      const other = await makePerson(ctx);
      expect(
        (await other.client.post(`/v1/posts/${p.id}/repost`)).statusCode,
      ).toBeGreaterThanOrEqual(400);
      // The author cannot widen the audience of a community discussion either.
      expect(
        (await owner.client.patch(`/v1/posts/${p.id}`, { audience: "public" })).statusCode,
      ).toBe(400);
      // Video is not offered in communities yet.
      const v = await owner.client.upload(
        "POST",
        `/v1/posts/video?clientId=${cid()}&audience=public&community=${slug}`,
        Buffer.from("x"),
        "v.mp4",
        "video/mp4",
      );
      expect(v.statusCode).toBe(400);
    });

    it("supports natural voice discussions", async () => {
      const owner = await makePerson(ctx);
      const { slug } = await make(owner);
      const q = new URLSearchParams({
        clientId: cid(),
        audience: "public",
        community: slug,
        caption: "hello from voice",
      });
      const r = await owner.client.upload(
        "POST",
        `/v1/posts/voice?${q}`,
        wav(2),
        "v.wav",
        "audio/wav",
      );
      expect(r.statusCode, r.body).toBe(201);
      const v = r.json().post as PostDto;
      expect(v.kind).toBe("voice");
      expect(v.community?.slug).toBe(slug);
      expect((await discussions(anon(), slug)).map((x) => x.id)).toContain(v.id);
      // Anyone who may read a public community may hear it; media from communities is never publicly cached.
      const media = await anon().get(`/v1/posts/${v.id}/audio`);
      expect(media.statusCode).toBe(200);
      expect(String(media.headers["cache-control"])).not.toMatch(/public/);
    });
  });

  describe("private communities", () => {
    it("show strangers only a card; discussions need approval", async () => {
      const owner = await makePerson(ctx);
      const { slug } = await make(owner, {
        access: "private",
        rules: [{ title: "Secret rule", body: "" }],
      });
      const secret = (await (await post(owner, slug, "members only talk")).json().post) as PostDto;
      const stranger = await makePerson(ctx);

      const card = await get(stranger.client, slug);
      expect(card).toMatchObject({
        canView: false,
        canPost: false,
        rules: null,
        access: "private",
      });
      expect((await get(anon(), slug)).canView).toBe(false);
      expect(await discussions(stranger.client, slug)).toEqual([]);
      expect((await stranger.client.get(`/v1/posts/${secret.id}`)).statusCode).toBe(404);
      expect((await anon().get(`/v1/posts/${secret.id}`)).statusCode).toBe(404);
      expect(
        (await stranger.client.get(`/v1/posts/${secret.id}/audio`)).statusCode,
      ).toBeGreaterThanOrEqual(400);
      expect((await post(stranger, slug, "let me in")).statusCode).toBe(403);
      expect((await stranger.client.get(`/v1/search?q=members&type=posts`)).json().posts).toEqual(
        [],
      );

      // Never listed for discovery or search, but the owner finds it under "mine".
      const list = async (c: Client, q: string) => {
        const r = await c.get(`/v1/communities?${q}`);
        expect(r.statusCode, r.body).toBe(200);
        return (r.json() as CommunitiesPage).items.map((i) => i.slug);
      };
      expect(await list(stranger.client, "scope=discover")).not.toContain(slug);
      expect(await list(stranger.client, `scope=discover&q=${slug}`)).not.toContain(slug);
      expect(await list(anon(), "scope=discover")).not.toContain(slug);
      expect(await list(owner.client, "scope=mine")).toContain(slug);
      expect((await anon().get("/v1/communities?scope=mine")).statusCode).toBe(401);

      // Asking to join creates a request; pending people still can't read.
      const asked = (await join(stranger, slug)).json().community as CommunityDto;
      expect(asked.me.status).toBe("pending");
      expect(asked.canView).toBe(false);
      expect((await stranger.client.get(`/v1/posts/${secret.id}`)).statusCode).toBe(404);
      const reqs = await members(owner.client, slug, "requests");
      expect(reqs.page.items.map((m) => m.username)).toEqual([stranger.username]);
      expect(
        (await owner.client.post(`/v1/communities/${slug}/requests/${stranger.username}/approve`))
          .statusCode,
      ).toBe(204);
      expect((await stranger.client.get(`/v1/posts/${secret.id}`)).statusCode).toBe(200);
      expect((await get(stranger.client, slug)).rules).toHaveLength(1);
    });

    it("denied requests stay out; invitations can be accepted directly", async () => {
      const owner = await makePerson(ctx);
      const { slug } = await make(owner, { access: "private" });
      const a = await makePerson(ctx);
      const b = await makePerson(ctx);
      await join(a, slug);
      expect(
        (await owner.client.post(`/v1/communities/${slug}/requests/${a.username}/deny`)).statusCode,
      ).toBe(204);
      expect((await get(a.client, slug)).canView).toBe(false);
      expect(
        (await owner.client.post(`/v1/communities/${slug}/requests/${a.username}/approve`))
          .statusCode,
      ).toBe(404);

      expect(
        (await owner.client.post(`/v1/communities/${slug}/invitations`, { username: b.username }))
          .statusCode,
      ).toBe(204);
      expect(
        (await owner.client.post(`/v1/communities/${slug}/invitations`, { username: b.username }))
          .statusCode,
      ).toBe(409);
      expect((await get(b.client, slug)).me.status).toBe("invited");
      expect((await get(b.client, slug)).canView).toBe(false);
      expect((await join(b, slug)).json().community.me.status).toBe("active");
    });

    it("respects who may invite them and generic errors for blocks and bans", async () => {
      const owner = await makePerson(ctx);
      const { slug } = await make(owner);
      const closed = await makePerson(ctx, { prefs: { whoCanInvite: "nobody" } });
      const blocker = await makePerson(ctx);
      await blocker.client.post(`/v1/users/${owner.username}/block`);
      const r1 = await owner.client.post(`/v1/communities/${slug}/invitations`, {
        username: closed.username,
      });
      const r2 = await owner.client.post(`/v1/communities/${slug}/invitations`, {
        username: blocker.username,
      });
      expect(r1.statusCode).toBe(403);
      expect(r2.statusCode).toBe(403);
      expect(r1.json().error.message).toBe(r2.json().error.message);
      expect(
        (
          await owner.client.post(`/v1/communities/${slug}/invitations`, {
            username: "no_such_person_x",
          })
        ).statusCode,
      ).toBe(403);
    });
  });

  describe("moderation roles", () => {
    async function room() {
      const owner = await makePerson(ctx);
      const mod = await makePerson(ctx);
      const mod2 = await makePerson(ctx);
      const m1 = await makePerson(ctx);
      const m2 = await makePerson(ctx);
      const outsider = await makePerson(ctx);
      const { slug } = await make(owner);
      for (const p of [mod, mod2, m1, m2]) await join(p, slug);
      for (const p of [mod, mod2])
        expect(
          (
            await owner.client.put(`/v1/communities/${slug}/members/${p.username}/role`, {
              role: "moderator",
            })
          ).statusCode,
        ).toBe(204);
      return { owner, mod, mod2, m1, m2, outsider, slug };
    }

    it("members cannot moderate; outsiders can't even tell the endpoints exist", async () => {
      const { m1, m2, outsider, slug, owner } = await room();
      const p = (await (await post(m2, slug, "a post")).json().post) as PostDto;
      const tries: [string, () => Promise<{ statusCode: number }>][] = [
        [
          "invite",
          () =>
            m1.client.post(`/v1/communities/${slug}/invitations`, { username: outsider.username }),
        ],
        [
          "remove post",
          () => m1.client.post(`/v1/communities/${slug}/posts/${p.id}/remove`, { reason: "nope" }),
        ],
        [
          "ban",
          () => m1.client.put(`/v1/communities/${slug}/bans/${m2.username}`, { reason: "x" }),
        ],
        ["remove member", () => m1.client.del(`/v1/communities/${slug}/members/${m2.username}`)],
        [
          "role",
          () =>
            m1.client.put(`/v1/communities/${slug}/members/${m2.username}/role`, {
              role: "moderator",
            }),
        ],
        ["edit", () => m1.client.patch(`/v1/communities/${slug}`, { description: "hacked" })],
        [
          "transfer",
          () => m1.client.post(`/v1/communities/${slug}/transfer`, { username: m1.username }),
        ],
        ["log", () => m1.client.get(`/v1/communities/${slug}/moderation-log`)],
        ["requests", () => m1.client.get(`/v1/communities/${slug}/members?view=banned`)],
      ];
      for (const [name, run] of tries) expect((await run()).statusCode, name).toBe(403);
      // Outsiders get "not found" for the same actions: no hint about the community's staff.
      expect(
        (await outsider.client.put(`/v1/communities/${slug}/bans/${m2.username}`, { reason: "x" }))
          .statusCode,
      ).toBe(404);
      expect(
        (
          await outsider.client.post(`/v1/communities/${slug}/posts/${p.id}/remove`, {
            reason: "nope",
          })
        ).statusCode,
      ).toBe(404);
      expect(
        (await anon().put(`/v1/communities/${slug}/bans/${m2.username}`, { reason: "x" }))
          .statusCode,
      ).toBe(401);
      expect((await get(owner.client, slug)).description).toBe("A place to talk");
      expect((await post(m2, slug, "still here")).statusCode).toBe(201);
    });

    it("moderators remove posts and sanction members, but not each other or the owner", async () => {
      const { owner, mod, mod2, m1, m2, slug } = await room();
      const bad = (await (await post(m1, slug, "rude post")).json().post) as PostDto;
      const reply = (await (
        await m2.client.post(`/v1/posts/${bad.id}/replies`, { body: "a reply", clientId: cid() })
      ).json().reply) as PostDto;
      expect(
        (await mod.client.post(`/v1/communities/${slug}/posts/${bad.id}/remove`, {})).statusCode,
      ).toBe(400);
      expect(
        (
          await mod.client.post(`/v1/communities/${slug}/posts/${bad.id}/remove`, {
            reason: "off topic",
          })
        ).statusCode,
      ).toBe(204);
      expect((await anon().get(`/v1/posts/${bad.id}`)).statusCode).toBe(404);
      expect((await anon().get(`/v1/posts/${reply.id}`)).statusCode).toBe(404);
      // A post from elsewhere can't be removed through this community.
      const elsewhere = (await (
        await owner.client.post("/v1/posts", {
          body: "personal",
          audience: "public",
          clientId: cid(),
        })
      ).json().post) as PostDto;
      expect(
        (
          await mod.client.post(`/v1/communities/${slug}/posts/${elsewhere.id}/remove`, {
            reason: "try",
          })
        ).statusCode,
      ).toBe(404);
      const { slug: other } = await make(owner);
      const inOther = (await (await post(owner, other, "in another")).json().post) as PostDto;
      expect(
        (
          await mod.client.post(`/v1/communities/${slug}/posts/${inOther.id}/remove`, {
            reason: "try",
          })
        ).statusCode,
      ).toBe(404);

      // Bans: members yes; moderators and the owner no.
      expect(
        (await mod.client.put(`/v1/communities/${slug}/bans/${mod2.username}`, { reason: "x" }))
          .statusCode,
      ).toBe(403);
      expect(
        (await mod.client.put(`/v1/communities/${slug}/bans/${owner.username}`, { reason: "x" }))
          .statusCode,
      ).toBe(403);
      expect(
        (await mod.client.del(`/v1/communities/${slug}/members/${mod2.username}`)).statusCode,
      ).toBe(403);
      expect(
        (await mod.client.put(`/v1/communities/${slug}/bans/${mod.username}`, {})).statusCode,
      ).toBe(400);
      expect(
        (await mod.client.put(`/v1/communities/${slug}/bans/${m1.username}`, { reason: "rude" }))
          .statusCode,
      ).toBe(204);
      expect(await roleOf(slug, m1)).toMatchObject({ status: "banned" });
      expect((await post(m1, slug, "back again")).statusCode).toBe(403);
      expect((await join(m1, slug)).statusCode).toBe(403);
      expect((await m1.client.post(`/v1/communities/${slug}/leave`)).statusCode).toBe(204);
      expect(await roleOf(slug, m1)).toMatchObject({ status: "banned" }); // leaving can't lift a ban
      expect((await members(mod.client, slug, "banned")).page.items.map((m) => m.username)).toEqual(
        [m1.username],
      );
      // Only moderators may lift it.
      expect((await m2.client.del(`/v1/communities/${slug}/bans/${m1.username}`)).statusCode).toBe(
        403,
      );
      expect((await mod.client.del(`/v1/communities/${slug}/bans/${m1.username}`)).statusCode).toBe(
        204,
      );
      expect((await join(m1, slug)).statusCode).toBe(200);

      // The owner can act on a moderator; removal is not a ban.
      expect(
        (await owner.client.del(`/v1/communities/${slug}/members/${mod2.username}`)).statusCode,
      ).toBe(204);
      expect(await roleOf(slug, mod2)).toMatchObject({ status: "left", role: "member" });
      expect((await join(mod2, slug)).statusCode).toBe(200);
      expect(
        (await owner.client.del(`/v1/communities/${slug}/members/${owner.username}`)).statusCode,
      ).toBe(400);
    });

    it("only the owner changes roles, name and access; moderators edit description, rules and topics", async () => {
      const { owner, mod, m1, slug } = await room();
      expect(
        (await mod.client.patch(`/v1/communities/${slug}`, { name: "Renamed" })).statusCode,
      ).toBe(403);
      expect(
        (await mod.client.patch(`/v1/communities/${slug}`, { access: "private" })).statusCode,
      ).toBe(403);
      const ok = await mod.client.patch(`/v1/communities/${slug}`, {
        description: "New description",
        topics: ["Culture", "art"],
        rules: [{ title: "No spam", body: "Ever" }],
      });
      expect(ok.statusCode, ok.body).toBe(200);
      expect(ok.json().community).toMatchObject({
        description: "New description",
        topics: ["art", "culture"],
      });
      expect((await mod.client.patch(`/v1/communities/${slug}`, {})).statusCode).toBe(400);
      expect(
        (
          await mod.client.put(`/v1/communities/${slug}/members/${m1.username}/role`, {
            role: "moderator",
          })
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await owner.client.patch(`/v1/communities/${slug}`, {
            name: "Renamed",
            access: "private",
          })
        ).statusCode,
      ).toBe(200);
      expect(
        (
          await owner.client.put(`/v1/communities/${slug}/members/${owner.username}/role`, {
            role: "member",
          })
        ).statusCode,
      ).toBe(400);
      expect(
        (
          await owner.client.put(`/v1/communities/${slug}/members/${mod.username}/role`, {
            role: "member",
          })
        ).statusCode,
      ).toBe(204);
      expect(
        (await mod.client.patch(`/v1/communities/${slug}`, { description: "demoted" })).statusCode,
      ).toBe(403);
      expect(
        (
          await owner.client.put(`/v1/communities/${slug}/members/${mod.username}/role`, {
            role: "wizard",
          })
        ).statusCode,
      ).toBe(400);
    });

    it("records every moderator action in a log only moderators can read", async () => {
      const { owner, mod, m1, m2, slug } = await room();
      const p = (await (await post(m2, slug, "log me")).json().post) as PostDto;
      await mod.client.post(`/v1/communities/${slug}/posts/${p.id}/remove`, { reason: "spam" });
      await mod.client.put(`/v1/communities/${slug}/bans/${m1.username}`, { reason: "harassment" });
      const log = (
        await owner.client.get(`/v1/communities/${slug}/moderation-log`)
      ).json() as ModLogPage;
      const actions = log.items.map((e) => e.action);
      expect(actions).toEqual(expect.arrayContaining(["remove_post", "ban", "promote"]));
      const ban = log.items.find((e) => e.action === "ban");
      expect(ban).toMatchObject({
        note: "harassment",
        actor: { username: mod.username },
        target: { username: m1.username },
      });
      expect(JSON.stringify(log)).not.toContain("log me"); // post content is never copied into the log
      expect((await m2.client.get(`/v1/communities/${slug}/moderation-log`)).statusCode).toBe(403);
      const page1 = (
        await owner.client.get(`/v1/communities/${slug}/moderation-log?limit=2`)
      ).json() as ModLogPage;
      expect(page1.items).toHaveLength(2);
      expect(page1.nextCursor).toBeTruthy();
      const page2 = (
        await owner.client.get(
          `/v1/communities/${slug}/moderation-log?limit=2&cursor=${page1.nextCursor}`,
        )
      ).json() as ModLogPage;
      expect(page2.items.map((e) => e.id)).not.toEqual(
        expect.arrayContaining(page1.items.map((e) => e.id)),
      );
      expect(
        (await owner.client.get(`/v1/communities/${slug}/moderation-log?cursor=garbage`))
          .statusCode,
      ).toBe(400);
    });
  });

  describe("ownership and size", () => {
    it("transfers ownership explicitly and when the owner leaves", async () => {
      const owner = await makePerson(ctx);
      const heir = await makePerson(ctx);
      const third = await makePerson(ctx);
      const { slug } = await make(owner);
      await join(heir, slug);
      await join(third, slug);
      expect(
        (await heir.client.post(`/v1/communities/${slug}/transfer`, { username: third.username }))
          .statusCode,
      ).toBe(403);
      expect(
        (await owner.client.post(`/v1/communities/${slug}/transfer`, { username: owner.username }))
          .statusCode,
      ).toBe(400);
      expect(
        (await owner.client.post(`/v1/communities/${slug}/transfer`, { username: heir.username }))
          .statusCode,
      ).toBe(204);
      expect(await roleOf(slug, heir)).toMatchObject({ role: "owner" });
      expect(await roleOf(slug, owner)).toMatchObject({ role: "moderator" });
      // The (new) owner leaves: the longest-standing moderator inherits.
      expect((await heir.client.post(`/v1/communities/${slug}/leave`)).statusCode).toBe(204);
      expect(await roleOf(slug, owner)).toMatchObject({ role: "owner", status: "active" });
      const owners = await ctx.db.execute<{ n: number }>(sql`
        select count(*)::int as n from community_members m join communities c on c.id = m.community_id
        where c.slug = ${slug} and m.role = 'owner' and m.status = 'active'`);
      expect(owners.rows[0]?.n).toBe(1);
    });

    it("deletes a community, with its discussions, when the last person leaves", async () => {
      const owner = await makePerson(ctx);
      const { slug } = await make(owner);
      const p = (await (await post(owner, slug, "bye")).json().post) as PostDto;
      expect((await owner.client.post(`/v1/communities/${slug}/leave`)).statusCode).toBe(204);
      expect((await anon().get(`/v1/communities/${slug}`)).statusCode).toBe(404);
      expect((await anon().get(`/v1/posts/${p.id}`)).statusCode).toBe(404);
    });

    it("hands a community on when the owner's account is deleted", async () => {
      const owner = await makePerson(ctx);
      const next = await makePerson(ctx);
      const solo = await makePerson(ctx);
      const { slug } = await make(owner);
      const { slug: lonely } = await make(solo);
      await join(next, slug);
      expect(await releaseOwnedCommunities(ctx, owner.userId)).toBe(1);
      expect(await roleOf(slug, next)).toMatchObject({ role: "owner" });
      await releaseOwnedCommunities(ctx, solo.userId);
      expect((await anon().get(`/v1/communities/${lonely}`)).statusCode).toBe(404);
    });

    it("enforces the member limit and never lists blocked people to each other", async () => {
      const owner = await makePerson(ctx);
      const a = await makePerson(ctx);
      const b = await makePerson(ctx);
      const { slug } = await make(owner, { kind: "space" });
      await ctx.db.execute(sql`update communities set max_members = 2 where slug = ${slug}`);
      expect((await join(a, slug)).statusCode).toBe(200);
      const full = await join(b, slug);
      expect(full.statusCode).toBe(409);
      await ctx.db.execute(sql`update communities set max_members = 5 where slug = ${slug}`);
      expect((await join(b, slug)).statusCode).toBe(200);
      await a.client.post(`/v1/users/${b.username}/block`);
      const seenByB = await members(b.client, slug);
      expect(seenByB.page.items.map((m) => m.username)).not.toContain(a.username);
      const seenByA = await members(a.client, slug);
      expect(seenByA.page.items.map((m) => m.username)).not.toContain(b.username);
    });
  });

  describe("discovery and paging", () => {
    it("lists public communities by name and topic with stable cursors", async () => {
      const owner = await makePerson(ctx);
      const tag = `topic${uniq()}`.toLowerCase().replace(/[^a-z0-9]/g, "");
      const slugs: string[] = [];
      for (let i = 0; i < 3; i++) slugs.push((await make(owner, { topics: [tag] })).slug);
      const viewer = await makePerson(ctx);
      const p1 = (
        await viewer.client.get(`/v1/communities?topic=${tag}&limit=2`)
      ).json() as CommunitiesPage;
      expect(p1.items).toHaveLength(2);
      const p2 = (
        await viewer.client.get(`/v1/communities?topic=${tag}&limit=2&cursor=${p1.nextCursor}`)
      ).json() as CommunitiesPage;
      expect([...p1.items, ...p2.items].map((i) => i.slug).sort()).toEqual([...slugs].sort());
      expect(p2.nextCursor).toBeNull();
      const byName = (
        await viewer.client.get(`/v1/communities?q=${slugs[0]}`)
      ).json() as CommunitiesPage;
      expect(byName.items.map((i) => i.slug)).toContain(slugs[0]);
      expect((await viewer.client.get("/v1/communities?cursor=zzz")).statusCode).toBe(400);
      expect((await viewer.client.get("/v1/communities?q=a")).statusCode).toBe(400);
      // A banned person isn't offered the community any more.
      await join(viewer, slugs[0] as string);
      await owner.client.put(`/v1/communities/${slugs[0]}/bans/${viewer.username}`, {});
      const after = (
        await viewer.client.get(`/v1/communities?topic=${tag}`)
      ).json() as CommunitiesPage;
      expect(after.items.map((i) => i.slug)).not.toContain(slugs[0]);
    });
  });
});
