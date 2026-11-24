# ADR 0016 — Feed, discovery, search and analytics

Status: accepted (Prompt 8)

## Context
VEYA's feed should connect people and encourage conversation, not maximise scrolling. We have no usage history yet, little content, and a privacy promise about voice and behaviour data.

## Decisions
1. **Explainable, rule-based ranking** (`modules/discover/ranking.ts`, a pure function). Score = recency + topic match + shared interests + friends-of-friends + live conversation + challenge + *meaningful* engagement + listening completion + new-voice/emerging boosts. Every shown post carries up to three human-readable reasons. Likes weigh least (log-scaled, capped) so likes alone cannot dominate; time-on-page is never collected.
2. **Diversity is part of ranking**: greedy re-pick that demotes repeat authors (×0.55 each) and long same-format runs (×0.85). Deterministic, so tests can assert it.
3. **Candidates are bounded**: the 400 newest public published roots from the last 14 days, filtered through the single visibility rule (`express/access.ts`). Ranked ids are cached in memory for 5 minutes; every page is re-hydrated through the visibility rule, so a cache can never reveal a post that became private.
4. **Cold start without fabrication**: no interests and no follows → the same ranking with only recency/popularity/new-voice terms, plus an honest note and links to set interests. No invented users, posts or activity.
5. **Hashtags** are a `post_tags` table (normalised NFKC lower-case, ≤8 per post, numbers ignored, top-level posts only). Interest slugs map to tag variants.
6. **Search** uses PostgreSQL (prefix indexes for people, GIN full-text for posts, tag prefix). A person who hides from discovery is findable only by their exact username; blocks apply both ways; followers-only/members-only profiles obey their audience.
7. **Analytics are counters, not histories**: `post_stats_daily`, `profile_visits_daily` (visitor not stored), `activity_days` (one row per person per day, for return visits), and a transient dedupe table purged after 2 days. No IP, user agent, device or per-person listening history. Honours `Sec-GPC`/`DNT` and a per-account opt-out. Events need a verified signed-in person.
8. **Communities are not built.** They do not exist as a data model, so nothing searches or ranks them and nothing pretends to.

## Consequences
- Ranking is understandable and testable but not personalised by behaviour; the same post can reappear across sessions.
- In-memory caches are per instance (see ADR 0008 for the same trade-off).
- An ML ranker can later replace `scorePost` behind the same interface once there is consented data to learn from.
