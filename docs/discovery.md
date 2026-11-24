# Feed, discovery, search and analytics

Implemented in Prompt 8. See ADR 0016 for the reasoning.

## Surfaces
| Surface | Where | Notes |
|---|---|---|
| For you / Popular | `/express` tabs, `GET /v1/discover/feed?mode=foryou\|popular&kind=` | Ranked, with reasons |
| Latest, Following, Conversations, Challenges, Yours | `/express` tabs, `GET /v1/posts` | Chronological/activity-based, unchanged logic |
| Kind filter | chips: All, Voice, Musical, Text, Video | Also on topic pages |
| Explore | `/explore`, `GET /v1/discover/topics`, `/creators` | Trending topics, interests with posts, new voices & rising creators |
| Topic page | `/t/<tag>` | Newest public posts with that hashtag |
| Search | `/explore?q=`, `GET /v1/search?q=&type=` | People, usernames, topics/hashtags, posts |
| Insights | `/insights`, `GET /v1/me/insights?days=` | Author's own counts |

## Ranking weights (`WEIGHTS` in `ranking.ts`)
| Signal | Points |
|---|---|
| Recency (half-life 36 h; Popular uses 25 pts, 72 h) | up to 40 |
| Topic matches your interests | 18 each, max 2 |
| Shared interests with the author | 5 each, max 3 |
| People you follow who follow the author | 8 each, max 3 |
| Live conversation (≥2 distinct recent repliers) | 12 + 3 per extra person (max 3 extra) |
| Challenge | 6 |
| Engagement: 6·log2(1+repliers) + 3·log2(1+reposts) + 1·log2(1+reactions) | cap 30 |
| Listening completion (smoothed, only with ≥5 plays) | up to 14 |
| New voice (author ≤3 posts) / rising creator (<50 followers, ≥1 replier) | 8 / 6 |
| Diversity | repeat author ×0.55 per earlier pick; 4th same format in a row ×0.85 |

No data means no penalty. Popular mode drops all personal terms.

## Privacy matrix
| Data | Stored? | Detail |
|---|---|---|
| Impressions, plays, completions per post | Yes, per day, as counts | No person attached |
| Profile visits | Yes, per day, as counts | Visitor not stored |
| Return visits | One row per person per day | Deleted with the account |
| Dedupe keys | 2 days, then purged | Needed to count once per person |
| IP, user agent, device, listening history | **No** | |
| Signed-out viewers | Nothing recorded | |
| GPC / DNT browsers, or `analyticsOptOut` | Nothing recorded | Settings → Preferences |

Voice replies, follows, shares and invitations are counted from their own tables. `pnpm --filter @veya/api metrics [days]` prints all the requested analytics in aggregate.

## Search privacy
Public posts of public profiles only for signed-out viewers; followers-only content follows follow status; blocks apply in both directions; accounts hidden from discovery are found only by exact username. Hidden posts behave like missing ones (404).

## Performance (measured, 3,000 users / 60,000 posts / ~30,000 replies, local Postgres 16)
| Operation | p50 | max |
|---|---|---|
| For you, first page (ranking computed) | 143 ms | 165 ms |
| For you, next page (cached ranking) | 11 ms | 12 ms |
| Popular (computed) | 160 ms | 195 ms |
| Topics, first computation / cached | 456 ms / <1 ms | |
| Creators shortlist (cached) | 4 ms | 353 ms cold |
| Search people prefix / word | 5 ms / 11 ms | 12 ms |
| Search tags / posts / all | 66 / 156 / 288 ms | 333 ms |
| Feed `?tag=` / `?kind=musical` | 21 / 81 ms | |
| Event batch of 40 | 159 ms | 222 ms |

Indexes: GIN full-text on published roots, partial discover index, text-pattern prefix indexes on handle and display name, `post_tags(tag)`. Media is lazy (`preload="none"` audio, `metadata` video, lazy images). Pagination is cursor-based; offsets are capped at 400 (feed) and 120 (search).

## Tests
API: 8 ranking unit tests, 27 discovery integration tests (privacy, paging, cache safety, analytics), 6 performance/plan tests. Web: tracker, hashtag links, reason text, Explore states. Real browsers: `node scripts/e2e-discover.cjs` (27 checks, three browser contexts, real API/engine).

## Limitations
- No behavioural personalisation; the same post may reappear across sessions.
- Candidate pool is the 400 newest public posts from 14 days; quiet networks will repeat.
- Caches are in memory per instance. First topics/creators computation is slow (~0.4–0.8 s) at 60k posts.
- Spam heuristics are weak; a topic needs ≥2 authors to trend.
- People-search word matching uses unindexed `LIKE`; `pg_trgm` is the upgrade. Search is capped at 120 results.
- Perf data has no video posts.
- **Communities do not exist yet**: not searchable, not recommended, nothing faked.
- No notifications for engagement.
- Ranking quality and the "meaningful interaction" goal are **unvalidated with real users**.

## Manual configuration
Apply migration `0007_discover` (`pnpm --filter @veya/api db:migrate`; it backfills hashtags). Run `pnpm --filter @veya/api purge` on a schedule (it also purges analytics dedupe rows). No new environment variables.
