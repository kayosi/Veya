import type {
  CreatorsPage,
  DiscoverPage,
  FeedKind,
  InsightsDto,
  SearchResult,
  TopicsDto,
} from "@veya/shared";
import { call } from "./identity-client";

const qs = (o: Record<string, string | undefined>) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== "") p.set(k, v);
  return p.toString();
};

export const discoverApi = {
  feed: (o: { mode: "foryou" | "popular"; kind: FeedKind; cursor?: string | null }) =>
    call<DiscoverPage>(
      "GET",
      `/v1/discover/feed?${qs({ mode: o.mode, kind: o.kind, cursor: o.cursor ?? undefined })}`,
    ),
  topics: () => call<TopicsDto>("GET", "/v1/discover/topics"),
  creators: () => call<CreatorsPage>("GET", "/v1/discover/creators"),
  search: (o: { q: string; type: "all" | "people" | "posts" | "tags"; offset?: number }) =>
    call<SearchResult>(
      "GET",
      `/v1/search?${qs({ q: o.q, type: o.type, offset: o.offset ? String(o.offset) : undefined, limit: o.type === "all" ? undefined : "10" })}`,
    ),
  insights: (days = 28) => call<InsightsDto>("GET", `/v1/me/insights?days=${days}`),
};

/** Plain-language reasons shown under a ranked post: why it is in front of you. */
export function reasonText(r: DiscoverPage["items"][number]["reasons"][number]): string {
  switch (r.code) {
    case "topic":
      return `About ${r.items.map((t) => `#${t}`).join(", ")}, which you're interested in`;
    case "shared_interests":
      return `Shares your interest in ${r.items.join(", ")}`;
    case "friends_follow":
      return r.count === 1
        ? "Followed by someone you follow"
        : `Followed by ${r.count} people you follow`;
    case "conversation":
      return `${r.people} people are talking about this`;
    case "challenge":
      return "A voice challenge you can answer";
    case "well_listened":
      return "People listen to this all the way through";
    case "new_voice":
      return "A new voice on VEYA";
    case "emerging":
      return "A rising creator";
    case "popular":
      return "Lots of real conversation around it";
    case "fresh":
      return "Just shared";
  }
}
