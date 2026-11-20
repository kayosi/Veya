# MEET: discovery, availability and invitations (Prompt 4)

Decision record: [ADR 0012](adr/0012-meet-discovery-and-invitations.md). Builds on [identity](identity.md).

## What a person can do (implemented, tested)
* **Discover people** (`/meet`): cards with photo, username, bio, country (only if shared), languages, interests, optional voice introduction, **why they were suggested**, Follow, and **Say hello**. Cursor pagination ("Show more people"), loading / empty / error states, no posting required.
* **Filters:** language, interests (up to 5), "wants to talk about" topic, available now, group conversations, include people I already follow. API also supports a country filter (people who share their country).
* **Availability (opt-in, off by default):** open to meeting people, interested in group discussions, up to 3 topics, "available now" for 30 min–4 h (self-expiring), private preferred languages, prefer same country.
* **Invitations:** send (optional ≤140-char note and topic), accept, decline ("Not now"), cancel, expire after 7 days, duplicate prevention, per-recipient invitation preference (everyone / people I follow / nobody), received / sent / accepted lists, pending count badge, and the right button on every profile.
* **Controls:** blocking removes both people from each other's discovery and cancels live invitations; discovery visibility (hidden accounts never appear); profile privacy (followers-only profiles only to approved followers).

## Recommendation logic (fully transparent)
Points: shared interest 3 (max 5), shared language 4 (max 2), mutual connection 2 (max 5), topic match 3 (max 2), available now 3, open to meeting 2, same country 1 (3 if preferred), new member 1. Order = points, then id. Nothing else is used: no activity, no tracking, no model. "Mutual connections" counts only people with public/members profiles who aren't blocked either way.

## Harassment protection
5/day (new accounts) or 15/day; 10 waiting; 30-day cooldown after a decline, 7 days after expiry, 24 h after cancel; 5 declines in a week pauses sending; verified email and a finished profile required; no links in notes; route rate limits (discover 60/min, invitations 30/hour); blocking ends everything.

## Tests
55 API integration tests (`apps/api/test/meet.test.ts`): ranking and reasons, filters, empty results, mutuals, consent (nothing visible or matched without it, withdrawal, expiry of "available now"), country privacy, followers-only, hidden/unfinished/deleted/suspended exclusion, the 54-combination eligibility matrix, blocking (both directions, mutuals, pending cancel, accepted history), invitation lifecycle and cooldowns, duplicates incl. five parallel sends and simultaneous A→B/B→A, authorization (only the right side may act; others get 404), preferences, mass-assignment, note validation, caps, decline suspension, route limits, pagination (75 and 45 rows, no gaps/duplicates, tampered cursors), and performance. 8 web tests cover cards, reasons, filters, invitation send/refusal, and consent-first availability.
Real-browser run (Chromium, phone viewport): discover → filters → say hello → invitations inbox (accept) → availability → profile.

### Measured performance (10,000 seeded people, 2 vCPU, local Postgres, API+DB in one process)
| Query | p50 | worst of 12 |
| --- | --- | --- |
| Discovery page (20) | 279 ms | 354 ms |
| Filtered (interest + language) | 109 ms | 152 ms |
| Deeper page via cursor | 377 ms | 442 ms |
Cost is linear in eligible people. Not measured: concurrent load, a remote database, or more than 10k people.

## Not built / limitations
* **Communities** (requested as a discovery signal) do not exist yet; no signal uses them. Topics (availability) and interests stand in for them. This is a roadmap item, not a hidden feature.
* **Accepting an invitation does not open a conversation** (messaging and voice come next). Notifications for invitations don't exist; the badge appears only when the page is open. The `notifyInvites` preference is stored but nothing is sent.
* Ranking is a first, hand-tuned table; weights are not validated with real users. Language "match" means a shared language code, not proficiency.
* Scoring is O(eligible people) per request (see above); no cache, no pre-filter.
* Mutual-connection counts reveal that people you follow follow the candidate (those follow lists are already public to signed-in users); only public/members profiles count.
* "Available now" and consent are per-person; there is no per-person visibility (e.g. only to followers).
* Invitation caps use account age from `users.created_at`; a determined abuser can still create many accounts (email verification and rate limits raise the cost; CAPTCHA/phone checks are not built).
* Reporting UI doesn't exist yet (blocking does); moderation tooling is Prompt-later.
* Maintenance (`pnpm --filter @veya/api purge`) must be scheduled; until then expired invitations are handled lazily on read.
* Not tested on real iOS/Android/Safari; no accessibility audit with assistive technology (semantic roles, labels and keyboard operation only).

## Manual configuration
None beyond identity's. Schedule the purge job (it now also expires invitations and deletes closed ones after 90 days). Migration `0003_meet` must be applied (`pnpm --filter @veya/api db:migrate`).
