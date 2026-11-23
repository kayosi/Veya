# Social graph and engagement

Prompt 7. Pillars served: **MEET** (follow interesting speakers, discover live conversations), **TALK** (move from a public thread into a private conversation, with consent), **EXPRESS** (react, reply with voice or musical voice, answer challenges, reuse a musical style).

## What is implemented

| Area | Behaviour | Where |
|---|---|---|
| Follow / unfollow | idempotent, never yourself, follow *requests* for private profiles | `modules/users` |
| Lists | followers, following, **mutuals** (`/connections`), **people you both follow** (`/u/:name/shared`), with Mutual / Follows you tags | `users/graph.ts`, `ConnectionsList` |
| Remove follower | `DELETE /v1/me/followers/:username` (no block needed) | `me/routes.ts` |
| Reactions | like, love, laugh, moved; one per person; replace or toggle off | `express/engagement.ts` |
| Comments / replies | text, voice, musical voice (existing replies) | `express/service.ts` |
| Reply policy | everyone, followers, nobody (author sets it, can change it later) | SQL `can_reply` |
| Reposts | public posts of public profiles only; shown in the sharer's profile and their followers' Following feed | `express/service.ts` feeds |
| Continue privately | invitation with post context, or opens the existing conversation | `engagement.continuePrivately` |
| Conversations | feed scope `active` | `service.ts` |
| Challenges | flag on a root post; feed scope `challenges`; "Respond" | composer, feed |
| Style reuse | opt-in `{mode, params}`; "Use this style" opens the studio preset | `posts.voice_style`, `VoiceStudio` |

## Privacy matrix

| Action | Needs | Hidden from the actor when |
|---|---|---|
| React | verified account; can see a published post; not your own | post invisible, blocked either way |
| See who reacted | being the author | everyone else gets 404 |
| Repost | the above + public audience + public-profile author + root post | otherwise 403 |
| Reply | the above + the author's reply policy | 403 with a clear message |
| Continue privately | can see the post; the author's invitation preference | 403 (preference), 404 (blocked / invisible) |
| Read a shared style | can see the post and the author shared it | 404 |
| See someone's follower lists | their profile grants *full* access | 403 |

Hidden things answer exactly like missing things (404), so a response never reveals that something exists.

## Anti-abuse measures (server-side)

* One reaction and one repost per person per post (database primary keys, not UI state).
* No self-reaction, self-repost, self-follow.
* No links in replies and in invitation notes; identical reply text refused for 10 minutes; at most 10 replies per person per thread per hour; retries of the same request are idempotent.
* Per-user hourly limits: reactions 120, reposts 30, replies 60, follows 120, invitations 30.
* Only positive reactions; no public reaction lists; counts never rank content, so there is nothing to farm.
* Blocking removes follows, hides both people from each other and removes their reactions from counts.
* Reply and reaction targets are checked with the same visibility predicate as reading.

## Musical interaction: what was evaluated

| Idea | Decision | Why |
|---|---|---|
| Reuse a musical style in a reply | **Built** (opt-in, style only) | A clear social purpose: answer someone *in their sound* without copying their voice. |
| Respond to voice challenges | **Built** | Gives a reason to talk to strangers (MEET) and a simple prompt (EXPRESS). |
| Musical conversation exchanges | **Built as ordinary musical voice replies** | The thread already is the exchange; no new mechanism needed. |
| Collaborative expressions (duets, shared tracks) | **Not built** | Needs co-authorship consent, joint deletion/ownership, moderation of mixed audio and a mixing pipeline; no evidence of demand. Revisit after usage data on challenges. |
| Live musical conversation | **Not built** | Separate real-time system (see Prompt 4/5 rules); calls stay natural and unprocessed. |

## Known limitations

* No notifications for reactions, replies, reposts or invitations from posts.
* Counts are computed per request (no counter cache); reaction reads are not paginated beyond the author's list.
* `active` is a simple threshold, not a recommendation; thresholds (3 replies, 2 people, 3 days) are untuned guesses.
* The link filter is a heuristic (common TLDs and `http(s)`/`www`); spaced-out or obfuscated links get through. It is a speed bump, not a spam solution; reports and blocks remain the backstop.
* Per-thread and per-hour limits are per account; a determined person with many accounts is not stopped (no device/IP reputation).
* The studio style preset depends on the engine's mode ids; if a mode is removed, the preset is ignored with a message.
* Rate limiting is in-memory (single instance, ADR 0008).
* A musical style's `savedId` is a bearer secret in the engine (ADR 0014): the API cannot prove the author owns it.

## Tests

* API integration (`apps/api/test/engagement.test.ts`, 17 tests, real PostgreSQL): reaction uniqueness and replacement, no self-reaction, 401/404 on hidden or blocked posts, author-only reactor list, repost rules and feed attribution/deduplication, reposts disappearing when the original is deleted, made private or blocked, reply policy, link/duplicate/flood guards, challenges, `active` thresholds, style opt-in, continue privately (invitation with context, existing conversation, preferences, blocks), graph idempotency, lists, privacy, paging, remove follower, follow requests.
* Web unit tests: reaction toggle/replace, own-post restrictions, attribution, challenge badge, continue privately, style link, connections lists.
* Real browsers (`scripts/e2e-engagement.cjs`, 30 checks): two to three Chromium contexts against the real API, web build and voice engine.

## Manual configuration

None new. Apply migration `0006_engagement.sql` (`pnpm --filter @veya/api db:migrate`).
