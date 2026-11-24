import type { FeedReason } from "@veya/shared";

/**
 * The ranking is a small, readable scoring function (ADR 0016). No machine learning, no hidden state.
 * Each term is capped so no single signal (recency, likes, a viral spike) can dominate, and every term
 * that adds points also yields a reason that is shown to the person.
 *
 *   score = recency + topics + shared interests + friends + conversation + meaningful engagement
 *         + listening + new voice / emerging
 *
 * "Meaningful engagement" counts people who REPLIED far more than people who reacted, so likes alone
 * cannot carry a post. Listening completion only counts once at least MIN_PLAYS people pressed play
 * (below that there is no signal, and no penalty either).
 */
export const WEIGHTS = {
  recency: 40,
  recencyHalfLifeHours: 36,
  popularRecency: 25,
  popularHalfLifeHours: 72,
  topic: 18,
  topicCap: 2,
  sharedInterest: 5,
  sharedInterestCap: 3,
  friend: 8,
  friendCap: 3,
  conversationBase: 12,
  conversationPerExtraPerson: 3,
  conversationExtraCap: 3,
  challenge: 6,
  replier: 6,
  repost: 3,
  reaction: 1,
  engagementCap: 30,
  listening: 14,
  newVoice: 8,
  emerging: 6,
  /** Each earlier pick by the same author multiplies a candidate's score by this. */
  authorRepeat: 0.55,
  /** A fourth kind-in-a-row (e.g. text after text after text after text) is gently demoted. */
  kindRun: 0.85,
} as const;

export const MIN_PLAYS = 5;
export const NEW_VOICE_MAX_POSTS = 3;
export const EMERGING_MAX_FOLLOWERS = 50;

export interface Features {
  id: string;
  authorId: string;
  /** "text" | "voice-natural" | "voice-musical" | "video" */
  shape: string;
  ageHours: number;
  topicMatches: string[];
  sharedInterests: string[];
  friendsFollow: number;
  authorFollowers: number;
  authorPosts: number;
  repliers: number;
  recentRepliers: number;
  reactions: number;
  reposts: number;
  plays: number;
  completions: number;
  challenge: boolean;
}

export interface Scored {
  f: Features;
  score: number;
  reasons: FeedReason[];
}

const decay = (ageHours: number, halfLife: number) => 0.5 ** (Math.max(0, ageHours) / halfLife);
const lg = (n: number) => Math.log2(1 + Math.max(0, n));

/** Smoothed completion rate; null until enough people have listened. */
export function completionRate(plays: number, completions: number): number | null {
  if (plays < MIN_PLAYS) return null;
  return (completions + 2) / (plays + 4);
}

export function engagementPoints(f: Pick<Features, "repliers" | "reposts" | "reactions">): number {
  return Math.min(
    WEIGHTS.engagementCap,
    WEIGHTS.replier * lg(f.repliers) +
      WEIGHTS.repost * lg(f.reposts) +
      WEIGHTS.reaction * lg(f.reactions),
  );
}

export function scorePost(f: Features, mode: "foryou" | "popular"): Scored {
  const W = WEIGHTS;
  const reasons: FeedReason[] = [];
  let score =
    mode === "popular"
      ? W.popularRecency * decay(f.ageHours, W.popularHalfLifeHours)
      : W.recency * decay(f.ageHours, W.recencyHalfLifeHours);

  if (mode === "foryou") {
    const t = Math.min(W.topicCap, f.topicMatches.length);
    if (t > 0) {
      score += t * W.topic;
      reasons.push({ code: "topic", items: f.topicMatches.slice(0, 3) });
    }
    const si = Math.min(W.sharedInterestCap, f.sharedInterests.length);
    if (si > 0) {
      score += si * W.sharedInterest;
      reasons.push({ code: "shared_interests", items: f.sharedInterests.slice(0, 3) });
    }
    const fr = Math.min(W.friendCap, f.friendsFollow);
    if (fr > 0) {
      score += fr * W.friend;
      reasons.push({ code: "friends_follow", count: f.friendsFollow });
    }
  }

  if (f.recentRepliers >= 2) {
    score +=
      W.conversationBase +
      Math.min(W.conversationExtraCap, f.recentRepliers - 2) * W.conversationPerExtraPerson;
    reasons.push({ code: "conversation", people: f.recentRepliers });
  }
  if (f.challenge) {
    score += W.challenge;
    reasons.push({ code: "challenge" });
  }

  const eng = engagementPoints(f);
  score += eng;
  if (mode === "popular" && eng > 0) reasons.push({ code: "popular" });

  const rate = completionRate(f.plays, f.completions);
  if (rate !== null) {
    score += W.listening * rate;
    if (rate >= 0.6) reasons.push({ code: "well_listened" });
  }

  if (f.authorPosts <= NEW_VOICE_MAX_POSTS) {
    score += W.newVoice;
    reasons.push({ code: "new_voice" });
  } else if (f.authorFollowers < EMERGING_MAX_FOLLOWERS && f.repliers >= 1) {
    score += W.emerging;
    reasons.push({ code: "emerging" });
  }

  if (reasons.length === 0 && f.ageHours < 6) reasons.push({ code: "fresh" });
  return { f, score, reasons: reasons.slice(0, 3) };
}

/**
 * Diversity: pick greedily; each earlier pick by the same author scales a candidate by `authorRepeat`, and
 * a fourth post of the same kind in a row is demoted. Deterministic (ties break on id).
 */
export function diversify(items: Scored[]): Scored[] {
  const left = [...items];
  const out: Scored[] = [];
  const perAuthor = new Map<string, number>();
  while (left.length) {
    const run = (() => {
      let n = 0;
      const k = out[out.length - 1]?.f.shape;
      for (let i = out.length - 1; i >= 0 && out[i]?.f.shape === k; i--) n++;
      return { kind: k, n };
    })();
    let best = -1;
    let bestAdj = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < left.length; i++) {
      const c = left[i] as Scored;
      let adj = c.score * WEIGHTS.authorRepeat ** (perAuthor.get(c.f.authorId) ?? 0);
      if (run.n >= 3 && c.f.shape === run.kind) adj *= WEIGHTS.kindRun;
      const better =
        adj > bestAdj || (adj === bestAdj && best >= 0 && c.f.id > (left[best] as Scored).f.id);
      if (better) {
        best = i;
        bestAdj = adj;
      }
    }
    const [pick] = left.splice(best, 1) as [Scored];
    out.push(pick);
    perAuthor.set(pick.f.authorId, (perAuthor.get(pick.f.authorId) ?? 0) + 1);
  }
  return out;
}
