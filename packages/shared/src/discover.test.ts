import { describe, expect, it } from "vitest";
import { analyticsBatchSchema, extractTags, MAX_TAGS_PER_POST, searchQuerySchema } from "./index";

describe("hashtags", () => {
  it("finds, lower-cases and de-duplicates tags in any script", () => {
    expect(extractTags("Loving #Jazz and #jazz, also #Música and #音楽!")).toEqual([
      "jazz",
      "música",
      "音楽",
    ]);
  });
  it("ignores numbers, one-letter tags, urls fragments and entities", () => {
    expect(extractTags("#1 #a #123 page#section a&#39; email#x")).toEqual([]);
    expect(extractTags("tel #2024q4 ok")).toEqual(["2024q4"]);
  });
  it("caps the number of tags per post and tolerates empty input", () => {
    const many = Array.from({ length: 30 }, (_, i) => `#tag${i}`).join(" ");
    expect(extractTags(many)).toHaveLength(MAX_TAGS_PER_POST);
    expect(extractTags(null)).toEqual([]);
    expect(extractTags("")).toEqual([]);
  });
});

describe("discovery contracts", () => {
  it("search needs two characters and caps its page", () => {
    expect(searchQuerySchema.safeParse({ q: "a" }).success).toBe(false);
    expect(searchQuerySchema.safeParse({ q: "  ab " }).data?.q).toBe("ab");
    expect(searchQuerySchema.safeParse({ q: "ab", offset: 101 }).success).toBe(false);
    expect(searchQuerySchema.safeParse({ q: "ab", limit: 21 }).success).toBe(false);
  });
  it("event batches are bounded and strict", () => {
    const id = "00000000-0000-4000-8000-000000000000";
    expect(analyticsBatchSchema.safeParse({ events: [] }).success).toBe(false);
    expect(
      analyticsBatchSchema.safeParse({ events: Array(51).fill({ type: "visit" }) }).success,
    ).toBe(false);
    expect(analyticsBatchSchema.safeParse({ events: [{ type: "play", postId: id }] }).success).toBe(
      true,
    );
    expect(
      analyticsBatchSchema.safeParse({ events: [{ type: "play", postId: "x" }] }).success,
    ).toBe(false);
    expect(analyticsBatchSchema.safeParse({ events: [{ type: "visit" }], extra: 1 }).success).toBe(
      false,
    );
    expect(
      analyticsBatchSchema.safeParse({ events: [{ type: "listened_to", postId: id }] }).success,
    ).toBe(false);
  });
});
