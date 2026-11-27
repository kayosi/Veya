# ADR 0018 — Trust & safety model and security hardening (Prompt 10)

Status: accepted · Date: 2026-11-27

## Context
VEYA had blocking and basic reporting but no way to *act* on a report, no appeals, no mute, and a voice engine that
trusted anyone who could reach it. A production review also had to re-verify earlier work rather than assume it.

## Decisions
1. **Staff are granted only through a CLI** (`pnpm --filter @veya/api staff grant <user> <moderator|admin>`), never the API. Every `/v1/staff/*` route
   answers 404 to non-staff and runs that check *before* validation, so nothing about the surface leaks.
2. **One audit table, `moderation_actions`.** Warnings, restrictions, suspensions and content removals are rows. Active restrictions are
   derived (unexpired, unreversed `restrict` rows) rather than kept in a second table that could drift.
3. **Restrictions are scoped** (posting, messaging, calls, invitations) and time-boxed (1–90 days). Everything else keeps working.
4. **Suspension** sets `users.status='suspended'` (+ optional end), revokes sessions, closes sockets (4003), hides the person, and expires lazily at login
   and in the purge job. The person appeals with credentials (`POST /v1/appeals/suspended`, same lockout as login).
5. **Removed posts** use `posts.status='removed'`: invisible to everyone including the author, restorable on a successful appeal, hard-deleted after 60 days.
   Removed *messages* are not restorable (documented limitation).
6. **Appeals are four-eyes**: the actor cannot decide; 30-day window; one per action; staff notes are never shown to the person.
7. **Muting is silent and one-way**: hides posts and notifications, no effect on the other person. Not a block.
8. **Voice-specific reasons** (`voice_impersonation`, `non_consensual_recording`, `self_harm`) feed a priority rank (urgent/high/normal) for the queue.
9. **Voice engine ownership.** The engine had no concept of an owner: any caller could read any recording. It now requires an HMAC token
   `<owner>.<exp>.<sig>` minted by the API, and every recording is scoped to its owner. Without `VOICE_ENGINE_AUTH_SECRET` it runs in open dev mode,
   which production validation refuses (`VOICE_ENGINE_REQUIRE_AUTH=true` makes the engine itself refuse to start without a 32+ char secret).
10. **Web CSP with a per-request nonce** (`apps/web/src/proxy.ts`). Pages render dynamically because the layout reads `headers()`.

## Consequences
+ Reports lead to auditable, reversible, appealable outcomes. + Engine data is no longer world-readable to anything that can reach the port.
− Moderation records are deleted with the account (cascade); staff cannot act without a report; no proactive tooling; no staff UI beyond a minimal console.
− Dynamic rendering for all pages (no static HTML) — acceptable at this stage; revisit with a CDN-friendly shell.
