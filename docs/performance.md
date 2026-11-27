# Performance findings (Prompt 10)

**What these numbers are:** timings on one development machine (API, Postgres, engine and browser on the same host, no network latency, no CDN, no real phones). They show *query and processing behaviour at scale*, not user-perceived latency. Reproduce with `scripts/perf-endpoints.cjs` (seeded 20,000 users, ~200,000 published posts, ~400,000 follows; 40 requests per endpoint, signed in, one viewer following 200 people). Seed data was deleted afterwards.

## Measured: API endpoints at 200k posts
| Endpoint | p50 ms | p95 ms | Note |
|---|---|---|---|
| Feed: latest (page of 20) | 54–76 | 76–131 | keyset-paginated, index-backed |
| Feed: following (200 followed) | 34–38 | 43–51 | |
| Feed: active conversations | 12 | 14–20 | |
| Discover feed | 9 | 12–44 | cached ranking, re-hydrated through the visibility rule |
| Meet: people discovery | 15 | 21 | |
| Notifications | 4 | 6–7 | |
| Search: people | 5 | 8 | |
| Search: **rare word** in posts | 8–10 | 13–14 | GIN full-text index |
| Search: **word present in every post** | **~1,120** | **~1,310** | **Finding P1** |

**P1 — full-text search degrades with very common words.** Ranking is `ts_rank` over *all* matches (here 200,000 rows → ~860 ms in Postgres). My attempt to cap candidates to the newest 2,000 did not help (the planner still chose the bitmap path) and was reverted. The synthetic dataset is extreme (100% match), but words like "the" are realistic with the `simple` text config. Options before scale: store a `tsvector` column, drop stop words/very-high-frequency terms from the query, rank only a bounded recent window using an explicit index scan, or move to a search engine. Search is rate-limited (60/min per client) which bounds, not removes, the cost. **Not a blocker for pilot; fix before 10k users.**

## Measured: voice engine (sine-wave test clips, not speech)
| Clip | melodic | rhythmic | harmonized |
|---|---|---|---|
| 6 s | 0.4 s | 0.4 s | 0.4 s |
| 30 s | 1.3 s | 1.5 s | 1.7 s |
Caveat: synthetic tones are cheap for pitch tracking; **real speech will be slower**. Re-measure with recorded speech on target hardware, and with `VOICE_ENGINE_CONCURRENCY` > 1 under load. Intelligibility is not measured by these numbers.

## Verified earlier (tests / e2e at 390 px)
No horizontal overflow on the pages checked (profile, standing, staff console, appeal) in `e2e-safety.cjs`; earlier prompts' e2e scripts covered express, discover, communities, calls in headless Chromium.

## Not measured (do not infer)
* Real mobile devices, Safari/iOS, low-end Android, 3G/high-latency networks, packet loss; data transfer per session.
* **Live call reliability**: signalling and state handling are tested with real WebSockets (`calls.test.ts`), media between two real browsers was exercised only in headless Chromium on one host. **TURN relay, NAT traversal, reconnection over real networks and group-call quality are unverified.**
* Recording and playback behaviour across browsers; video load times; background transcoding throughput under load.
* Concurrency/load: no load test was run (messages/sec, WebSocket connection counts, DB connection pool saturation).
* Database growth: only the feed/search paths above were tested; no EXPLAIN review of every query.

## Known performance risks
In-memory rate limiter and realtime hub (single instance); synchronous notification fan-out (capped at 200 subscribers); all web pages render dynamically (CSP nonce) — no static caching until an edge strategy exists; engine has no per-user quotas.
