import { z } from "zod";
import type { PostDto } from "./express";
import type { PersonCard } from "./identity";

// ── Hashtags ─────────────────────────────────────────────────────────────
export const MAX_TAGS_PER_POST = 8;
export const HASHTAG_RE = /(?<![\p{L}\p{N}_&])#([\p{L}\p{N}_]{2,40})/gu;
/** Normalised, de-duplicated hashtags of a text (lower-case NFKC, at most MAX_TAGS_PER_POST). */
export function extractTags(text: string | null | undefined): string[] {
  if (!text) return [];
  const out = new Set<string>();
  for (const m of text.matchAll(HASHTAG_RE)) {
    const tag = (m[1] as string).normalize("NFKC").toLowerCase();
    if (/^\d+$/.test(tag)) continue; // "#123" is a number, not a topic
    out.add(tag);
    if (out.size >= MAX_TAGS_PER_POST) break;
  }
  return [...out];
}

// ── Discovery feed ───────────────────────────────────────────────────────
export const KINDS = ["all", "voice", "musical", "text", "video"] as const;
export type FeedKind = (typeof KINDS)[number];

export const discoverFeedQuerySchema = z.object({
  /** foryou: ranked for you · popular: what people are talking about, same for everyone */
  mode: z.enum(["foryou", "popular"]).default("foryou"),
  kind: z.enum(KINDS).default("all"),
  cursor: z.string().max(512).optional(),
  limit: z.coerce.number().int().min(1).max(30).default(15),
});

/** Why a post is in someone's feed. Shown to the person; every point of score maps to a reason. */
export type FeedReason =
  | { code: "topic"; items: string[] }
  | { code: "shared_interests"; items: string[] }
  | { code: "friends_follow"; count: number }
  | { code: "conversation"; people: number }
  | { code: "challenge" }
  | { code: "well_listened" }
  | { code: "new_voice" }
  | { code: "emerging" }
  | { code: "popular" }
  | { code: "fresh" };

export interface RankedPost {
  post: PostDto;
  reasons: FeedReason[];
}
export interface DiscoverPage {
  items: RankedPost[];
  nextCursor: string | null;
  /** True when the person has no interests or follows yet, so the ranking could not be personalised. */
  coldStart: boolean;
}

export interface TopicDto {
  tag: string;
  posts: number;
  people: number;
}
export interface InterestTopic {
  slug: string;
  label: string;
  posts: number;
}
export interface TopicsDto {
  trending: TopicDto[];
  interests: InterestTopic[];
}

export interface CreatorCard {
  person: PersonCard;
  posts: number;
  followers: number;
  reasons: ("new_voice" | "emerging" | "musical")[];
}
export interface CreatorsPage {
  items: CreatorCard[];
}

// ── Search ───────────────────────────────────────────────────────────────
export const searchQuerySchema = z.object({
  q: z.string().trim().min(2).max(80),
  type: z.enum(["all", "people", "posts", "tags"]).default("all"),
  offset: z.coerce.number().int().min(0).max(100).default(0),
  limit: z.coerce.number().int().min(1).max(20).default(10),
});
export interface SearchResult {
  people: PersonCard[];
  tags: TopicDto[];
  posts: PostDto[];
  /** More results exist for the requested type (search pages are capped at 120 results). */
  hasMore: boolean;
}

// ── Analytics ────────────────────────────────────────────────────────────
export const EVENT_TYPES = ["impression", "play", "complete", "profile_visit", "visit"] as const;
export const analyticsEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.enum(["impression", "play", "complete"]), postId: z.uuid() }),
  z.object({ type: z.literal("profile_visit"), username: z.string().min(1).max(40) }),
  z.object({ type: z.literal("visit") }),
]);
export const analyticsBatchSchema = z
  .object({ events: z.array(analyticsEventSchema).min(1).max(50) })
  .strict();
export type AnalyticsEvent = z.infer<typeof analyticsEventSchema>;

/** What an author sees about their own posts: counts only, never who. */
export interface PostInsight {
  postId: string;
  kind: "text" | "voice" | "video";
  voiceKind: "natural" | "musical" | null;
  publishedAt: string;
  impressions: number;
  plays: number;
  completions: number;
  /** completions / plays, or null with fewer than 5 plays. */
  completionRate: number | null;
  replies: number;
  reactions: number;
  reposts: number;
}
export interface InsightsDto {
  days: number;
  posts: PostInsight[];
  profileVisits: number;
  activeDays: number;
}
