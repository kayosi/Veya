import { describe, expect, it } from "vitest";
import {
  completionRate,
  diversify,
  type Features,
  scorePost,
  WEIGHTS,
} from "../src/modules/discover/ranking";

const base = (o: Partial<Features> = {}): Features => ({
  id: "p",
  authorId: "a",
  shape: "text",
  ageHours: 2,
  topicMatches: [],
  sharedInterests: [],
  friendsFollow: 0,
  authorFollowers: 500,
  authorPosts: 20,
  repliers: 0,
  recentRepliers: 0,
  reactions: 0,
  reposts: 0,
  plays: 0,
  completions: 0,
  challenge: false,
  ...o,
});
const s = (o: Partial<Features>, mode: "foryou" | "popular" = "foryou") => scorePost(base(o), mode);

describe("ranking", () => {
  it("newer beats older, all else equal, and decays smoothly", () => {
    expect(s({ ageHours: 1 }).score).toBeGreaterThan(s({ ageHours: 48 }).score);
    expect(s({ ageHours: 0 }).score).toBeCloseTo(WEIGHTS.recency, 5);
    expect(s({ ageHours: WEIGHTS.recencyHalfLifeHours }).score).toBeCloseTo(WEIGHTS.recency / 2, 5);
  });

  it("likes alone cannot outrank real conversation", () => {
    const liked = s({ reactions: 10_000 });
    const talked = s({ repliers: 5 });
    expect(talked.score).toBeGreaterThan(liked.score);
    // and reactions are capped, so a flood is worth little
    expect(s({ reactions: 1_000_000 }).score - s({}).score).toBeLessThanOrEqual(
      WEIGHTS.engagementCap,
    );
  });

  it("listening completion counts only with enough plays, and never penalises a lack of data", () => {
    expect(completionRate(4, 4)).toBeNull();
    expect(s({ plays: 4, completions: 4 }).score).toBe(s({}).score);
    const good = s({ plays: 40, completions: 36 });
    const poor = s({ plays: 40, completions: 2 });
    expect(good.score).toBeGreaterThan(poor.score);
    expect(good.reasons).toContainEqual({ code: "well_listened" });
    expect(poor.reasons).not.toContainEqual({ code: "well_listened" });
  });

  it("personal signals apply to For you but not to Popular", () => {
    const f = {
      topicMatches: ["music"],
      sharedInterests: ["Music"],
      friendsFollow: 2,
      ageHours: 50,
    };
    expect(s(f).score).toBeGreaterThan(s({ ageHours: 50 }).score);
    expect(s(f).reasons.map((r) => r.code)).toEqual([
      "topic",
      "shared_interests",
      "friends_follow",
    ]);
    expect(s(f, "popular").score).toBe(s({ ageHours: 50 }, "popular").score);
    expect(s(f, "popular").reasons).toEqual([]);
  });

  it("every point of score has a reason, and reasons are capped at three", () => {
    const r = s({
      topicMatches: ["music"],
      sharedInterests: ["Music"],
      friendsFollow: 1,
      recentRepliers: 4,
      challenge: true,
      authorPosts: 1,
    });
    expect(r.reasons).toHaveLength(3);
    expect(s({ ageHours: 100 }).reasons).toEqual([]);
    expect(s({ ageHours: 1 }).reasons).toEqual([{ code: "fresh" }]);
  });

  it("new voices and emerging creators get a lift, established ones do not", () => {
    expect(s({ authorPosts: 1 }).reasons).toContainEqual({ code: "new_voice" });
    expect(s({ authorPosts: 9, authorFollowers: 10, repliers: 2 }).reasons).toContainEqual({
      code: "emerging",
    });
    expect(
      s({ authorPosts: 9, authorFollowers: 900, repliers: 2 }).reasons.map((r) => r.code),
    ).not.toContain("emerging");
  });

  it("diversity: one prolific author cannot fill the top of the feed", () => {
    const mine = Array.from({ length: 8 }, (_, i) =>
      scorePost(base({ id: `m${i}`, authorId: "star", ageHours: i * 0.1, repliers: 5 }), "foryou"),
    );
    const others = Array.from({ length: 4 }, (_, i) =>
      scorePost(base({ id: `o${i}`, authorId: `x${i}`, ageHours: 6 + i }), "foryou"),
    );
    const out = diversify([...mine, ...others].sort((a, b) => b.score - a.score));
    const top5 = out.slice(0, 5).filter((x) => x.f.authorId === "star").length;
    expect(top5).toBeLessThanOrEqual(2);
    expect(out).toHaveLength(12);
    expect(new Set(out.map((x) => x.f.id)).size).toBe(12);
  });

  it("diversity demotes a long run of the same kind and is deterministic", () => {
    const mk = () => [
      ...Array.from({ length: 5 }, (_, i) =>
        scorePost(base({ id: `t${i}`, authorId: `t${i}`, shape: "text", ageHours: i }), "foryou"),
      ),
      scorePost(base({ id: "v", authorId: "v", shape: "voice-musical", ageHours: 3.5 }), "foryou"),
    ];
    const a = diversify(mk().sort((x, y) => y.score - x.score)).map((x) => x.f.id);
    const b = diversify(mk().sort((x, y) => y.score - x.score)).map((x) => x.f.id);
    expect(a).toEqual(b);
    expect(a.indexOf("v")).toBeLessThanOrEqual(4);
  });
});
