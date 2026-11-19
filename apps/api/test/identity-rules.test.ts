import {
  displayNameSchema,
  MAX_VOICE_INTRO_SECONDS,
  registerSchema,
  usernameSchema,
} from "@veya/shared";
import { describe, expect, it } from "vitest";
import { loadEnv } from "../src/config/env";
import { hashPassword, newToken, sha256, verifyPassword } from "../src/lib/crypto";
import { parseRange, sniffAudioFormat } from "../src/lib/media";
import { passwordProblem } from "../src/modules/auth/password-policy";
import { isReservedUsername, skeleton } from "../src/modules/auth/usernames";
import {
  contactAllowed,
  discoverable,
  NO_RELATION,
  type Relation,
  resolveAccess,
  type TargetState,
} from "../src/modules/users/visibility";

const target = (over: Partial<TargetState> = {}): TargetState => ({
  userId: "t",
  accountStatus: "active",
  onboardingCompleted: true,
  profileVisibility: "public",
  ...over,
});
const rel = (over: Partial<Relation> = {}): Relation => ({ ...NO_RELATION, ...over });

describe("resolveAccess (pure)", () => {
  it("public is full for everyone, signed in or not", () => {
    expect(resolveAccess(null, target(), NO_RELATION)).toBe("full");
    expect(resolveAccess("v", target(), NO_RELATION)).toBe("full");
  });
  it("members: limited when signed out", () => {
    expect(resolveAccess(null, target({ profileVisibility: "members" }), NO_RELATION)).toBe(
      "limited",
    );
    expect(resolveAccess("v", target({ profileVisibility: "members" }), NO_RELATION)).toBe("full");
  });
  it("followers: only an ACTIVE follow unlocks it (pending does not)", () => {
    const t = target({ profileVisibility: "followers" });
    expect(resolveAccess("v", t, NO_RELATION)).toBe("limited");
    expect(resolveAccess("v", t, rel({ viewerFollows: "pending" }))).toBe("limited");
    expect(resolveAccess("v", t, rel({ viewerFollows: "active" }))).toBe("full");
  });
  it("a block in either direction hides the profile regardless of visibility or follows", () => {
    expect(resolveAccess("v", target(), rel({ blockedByViewer: true }))).toBe("none");
    expect(
      resolveAccess("v", target(), rel({ blockedByTarget: true, viewerFollows: "active" })),
    ).toBe("none");
  });
  it("inactive or unfinished accounts are invisible to others but the owner can still see their own", () => {
    expect(resolveAccess("v", target({ accountStatus: "suspended" }), NO_RELATION)).toBe("none");
    expect(resolveAccess("v", target({ accountStatus: "pending_deletion" }), NO_RELATION)).toBe(
      "none",
    );
    expect(resolveAccess("v", target({ onboardingCompleted: false }), NO_RELATION)).toBe("none");
    expect(resolveAccess("t", target({ onboardingCompleted: false }), NO_RELATION)).toBe("full");
    expect(resolveAccess("t", target({ accountStatus: "suspended" }), NO_RELATION)).toBe("none");
  });
});

describe("contactAllowed / discoverable (pure)", () => {
  it("follows the policy and blocks always win", () => {
    expect(contactAllowed("everyone", NO_RELATION)).toBe(true);
    expect(contactAllowed("nobody", rel({ targetFollows: "active" }))).toBe(false);
    expect(contactAllowed("following", NO_RELATION)).toBe(false);
    expect(contactAllowed("following", rel({ targetFollows: "pending" }))).toBe(false);
    expect(contactAllowed("following", rel({ targetFollows: "active" }))).toBe(true);
    expect(contactAllowed("everyone", rel({ blockedByTarget: true }))).toBe(false);
    expect(contactAllowed("everyone", rel({ blockedByViewer: true }))).toBe(false);
  });
  it("hidden accounts, blocked pairs and yourself are never discoverable", () => {
    const t = { ...target(), discoveryVisibility: "everyone" as const };
    expect(discoverable(t, NO_RELATION, "v")).toBe(true);
    expect(discoverable({ ...t, discoveryVisibility: "hidden" }, NO_RELATION, "v")).toBe(false);
    expect(discoverable(t, rel({ blockedByTarget: true }), "v")).toBe(false);
    expect(discoverable(t, NO_RELATION, "t")).toBe(false);
  });
});

describe("passwords", () => {
  it("hashes with Argon2id, verifies, and never matches a different password", async () => {
    const h = await hashPassword("correct horse battery staple");
    expect(h).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    expect(await verifyPassword(h, "correct horse battery staple")).toBe(true);
    expect(await verifyPassword(h, "correct horse battery stapl")).toBe(false);
    expect(await verifyPassword("not-a-hash", "x")).toBe(false);
  });
  it("salts every hash", async () => {
    expect(await hashPassword("same-password-twice")).not.toBe(
      await hashPassword("same-password-twice"),
    );
  });
  it("treats canonically equivalent Unicode as the same password", async () => {
    const h = await hashPassword("café-passphrase-1");
    expect(await verifyPassword(h, "café-passphrase-1")).toBe(true);
  });
  it("policy: length, common, repetition, personal info; no composition rules", () => {
    expect(passwordProblem("short")).toMatch(/at least/);
    expect(passwordProblem("password123")).toMatch(/common/);
    expect(passwordProblem("aaaaaaaaaaaa")).toMatch(/repetitive/);
    expect(passwordProblem("janedoe-forever-1", { email: "janedoe@x.co" })).toMatch(/email name/);
    expect(passwordProblem("alllowercasewordsonly")).toBeNull();
    expect(passwordProblem("correct horse battery staple")).toBeNull();
    expect(passwordProblem("x".repeat(129))).toMatch(/at most/);
  });
  it("tokens are 256-bit, unique and hashed with SHA-256", () => {
    const a = newToken();
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(a).not.toBe(newToken());
    expect(sha256("x")).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("usernames and names", () => {
  it("normalises and validates usernames", () => {
    expect(usernameSchema.parse("  Amina_K ")).toBe("amina_k");
    for (const bad of ["ab", "1abc", "has space", "émile", "a".repeat(31), "-dash"])
      expect(usernameSchema.safeParse(bad).success, bad).toBe(false);
  });
  it("catches look-alikes of reserved words", () => {
    expect(skeleton("v3ya")).toBe(skeleton("veya"));
    for (const u of ["admin", "adm1n", "Supp0rt", "veya", "v3ya_team", "official_veya", "help"])
      expect(isReservedUsername(u.toLowerCase()), u).toBe(true);
    for (const u of ["amina", "kevin_t", "helpful_ben", "administrate"])
      expect(isReservedUsername(u), u).toBe(false);
  });
  it("rejects spoofing characters in display names but allows real-world names", () => {
    for (const bad of ["ab‮c", "a​b", "line\nbreak", "\u0007bell"])
      expect(displayNameSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    for (const good of [
      "Amina Wanjiru",
      "José Álvarez",
      "李小龍",
      "Zoë O'Neil-Smith",
      "محمد",
      "😀 Sam",
    ])
      expect(displayNameSchema.safeParse(good).success, good).toBe(true);
  });
  it("registration requires explicit age and terms consent", () => {
    const base = {
      email: "a@b.co",
      password: "long-enough-password",
      username: "amina",
      displayName: "A",
    };
    expect(
      registerSchema.safeParse({ ...base, ageConfirmed: true, acceptTerms: true }).success,
    ).toBe(true);
    expect(registerSchema.safeParse({ ...base, ageConfirmed: true }).success).toBe(false);
    expect(
      registerSchema.safeParse({ ...base, ageConfirmed: "true", acceptTerms: true }).success,
    ).toBe(false);
  });
});

describe("media helpers", () => {
  it("sniffs containers from magic bytes, not names", () => {
    const pad = Buffer.alloc(16);
    expect(sniffAudioFormat(Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), pad]))).toBe(
      "webm",
    );
    expect(sniffAudioFormat(Buffer.concat([Buffer.from("OggS"), pad]))).toBe("ogg");
    expect(sniffAudioFormat(Buffer.concat([Buffer.alloc(4), Buffer.from("ftypisom"), pad]))).toBe(
      "mp4",
    );
    expect(
      sniffAudioFormat(
        Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WAVE"), pad]),
      ),
    ).toBe("wav");
    expect(sniffAudioFormat(Buffer.concat([Buffer.from("ID3"), pad]))).toBe("mp3");
    expect(sniffAudioFormat(Buffer.from("<?php echo 1; ?> not audio at all"))).toBeNull();
    expect(MAX_VOICE_INTRO_SECONDS).toBe(45);
  });
  it("parses byte ranges strictly", () => {
    expect(parseRange(undefined, 100)).toBeNull();
    expect(parseRange("bytes=0-9", 100)).toEqual({ start: 0, end: 9 });
    expect(parseRange("bytes=90-", 100)).toEqual({ start: 90, end: 99 });
    expect(parseRange("bytes=-10", 100)).toEqual({ start: 90, end: 99 });
    expect(parseRange("bytes=0-9999", 100)).toEqual({ start: 0, end: 99 });
    for (const bad of [
      "bytes=100-",
      "bytes=9-3",
      "items=0-1",
      "bytes=a-b",
      "bytes=0-1,5-6",
      "bytes=-",
    ])
      expect(parseRange(bad, 100), bad).toBe("invalid");
  });
});

describe("environment safety", () => {
  const base = { DATABASE_URL: "postgres://u:p@localhost/db", WEB_ORIGIN: "http://localhost:3000" };
  it("refuses to run production with the log email transport (it would write secret links to logs)", () => {
    expect(() => loadEnv({ ...base, NODE_ENV: "production" })).toThrow(/EMAIL_TRANSPORT/);
    expect(() => loadEnv({ ...base, NODE_ENV: "production", EMAIL_TRANSPORT: "smtp" })).toThrow(
      /SMTP_URL/,
    );
    expect(
      loadEnv({
        ...base,
        NODE_ENV: "production",
        EMAIL_TRANSPORT: "smtp",
        SMTP_URL: "smtps://u:p@smtp.example.com:465",
      }).EMAIL_TRANSPORT,
    ).toBe("smtp");
  });
  it("defaults to log in development and memory in tests", () => {
    expect(loadEnv({ ...base, NODE_ENV: "development" }).EMAIL_TRANSPORT).toBe("log");
    expect(loadEnv({ ...base, NODE_ENV: "test" }).EMAIL_TRANSPORT).toBe("memory");
  });
});
