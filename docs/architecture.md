# Architecture

## Principles

1. **Modular monolith first.** One deployable API, strict internal module boundaries. Split a module out
   only when a measured need (scaling, isolation, team ownership) demands it.
2. **Boring, replaceable infrastructure.** PostgreSQL, S3-compatible object storage, a CDN, WebRTC.
3. **Server-side authority.** All validation and authorization happen on the server.
4. **Honest status.** Every capability is exactly one of: implemented, mocked, awaiting configuration, roadmap.
5. **Privacy by default.** Voice recordings are personal data (see "Voice data" below).

## Stack (implemented)

| Layer | Choice | Why |
| --- | --- | --- |
| Language | TypeScript (strict, `noUncheckedIndexedAccess`) end to end | One language, shared schemas |
| Web | Next.js 16 (React 19), CSS Modules + design tokens | Mobile-first, fast first load, no CSS framework dependency |
| API | Fastify 5, zod validation, pino logs | Fast, small, explicit |
| Database | PostgreSQL 16 + Drizzle ORM, SQL migrations | Relational data; migrations are reviewable plain SQL |
| Tests | Vitest (+ Testing Library) | One runner everywhere |
| Lint/format | Biome | One tool, fast |

## Target module map (API)

Modules live under `apps/api/src/modules/<name>/` and own their routes, services and schema file.
A module may call another module's **service interface**, never its tables directly.

| Module | Responsibility | Pillar | Status |
| --- | --- | --- | --- |
| `health` | liveness / readiness | – | **built** |
| `identity` | accounts, sessions, profiles | all | schema only |
| `social` | follows, blocks | MEET | planned |
| `discovery` | people search by interest / language | MEET | planned |
| `messaging` | conversations, text + voice messages | TALK | planned |
| `realtime` | signaling, presence, live voice rooms | TALK | planned |
| `media` | uploads, storage, transcoding jobs | EXPRESS | planned |
| `voice` | recordings, musical transformation jobs | EXPRESS | planned |
| `publishing` | posts, comments, reactions | EXPRESS | planned |
| `feeds` | home / discovery feeds | MEET/EXPRESS | planned |
| `notifications` | in-app, push, email | all | planned |
| `communities` | communities, rooms, group conversations | MEET/TALK | planned (late) |
| `safety` | reports, moderation queue, enforcement | all | planned |

## Real-time voice (planned, not built)

- **Transport: WebRTC.** Start with **1:1 calls peer-to-peer** with STUN/TURN. A **TURN server is mandatory**
  for real-world reliability (symmetric NATs, mobile networks); budget for its bandwidth.
- **Signaling:** WebSocket endpoint in the `realtime` module (JSON messages, authenticated, reconnect with backoff).
- **Small groups (≤ ~6):** mesh stops scaling quickly. Plan an **SFU** (e.g. LiveKit, mediasoup) as a
  *separate process*, which is the first justified exception to "single deployable".
- **Live conversations stay natural and unprocessed.** Musical processing does not run in the live path.
- Must handle: mic permission denial, device switching, network loss and ICE restart, echo/noise
  suppression (browser built-ins first), low-bandwidth Opus settings.

## Recorded voice & musical voice (prototype built; production pipeline planned)

**Prototype (built):** `services/voice-engine` is a standalone Python service (FastAPI) using classical DSP
(WORLD analysis + TD-PSOLA), reached by the web app at `NEXT_PUBLIC_VOICE_ENGINE_URL`. It is deliberately outside
the Node modular monolith: the audio ecosystem is Python/C, and it has no database or auth yet. See ADR 0010 and
`docs/voice-engine/`. The pipeline below is the **target** production shape; none of it exists yet.

Separate system from live voice. Pipeline:

1. Client records (MediaRecorder, Opus/WebM or AAC/MP4 depending on browser) and uploads **directly to
   object storage** through a short-lived presigned URL (the API never proxies media bytes).
2. API records a `voice_recordings` row (status `uploaded`) and enqueues a job.
3. A **worker** (same codebase, separate process) validates and normalises (FFmpeg), extracts the waveform
   peaks, and stores the original and a delivery rendition.
4. Musical transformation is an **optional, user-initiated job** producing a *new* asset linked to the original
   (`voice_transformations`). The original is never overwritten.

Open technical questions (see `risks.md`): whether to use DSP (pitch/time manipulation, auto-tune-style
quantisation, harmonisation) or ML models; where inference runs; latency and cost per minute of audio;
how to keep intelligibility measurable. **The prototype with objective checks now exists (DSP, no ML); human listening validation is still outstanding and gates the production design.** No voice cloning by default.

## Media storage & delivery (planned)

S3-compatible object storage (Cloudflare R2 / S3 / MinIO locally) behind a CDN. Private by default;
signed URLs for private media. Delivery renditions sized for low-bandwidth mobile. Lifecycle rules for
retention and deletion.

## Queue / jobs (planned)

Start with **PostgreSQL-backed jobs** (e.g. `pg-boss`) to avoid adding Redis on day one. Add Redis only when a
concrete need appears (rate-limit sharing across instances, pub/sub for realtime fan-out, caching).

## Notifications & feeds (notifications built in Prompt 9)

In-app notifications (table + the existing WebSocket) and opt-in payload-free Web Push are built; see ADR 0017. Feeds start as **fan-out-on-read
chronological queries** with proper indexes; ranking and fan-out-on-write are optimisations to earn later.

## Cross-cutting (implemented in the foundation)

- **Error contract:** every non-2xx body is `{ error: { code, message, requestId, issues? } }`
  (`@veya/shared`). Unexpected errors never leak internals (tested).
- **Validation:** `validate(schema, input)` throws a `VALIDATION_ERROR` with per-field issues.
- **Logging:** pino JSON (pretty in dev), request-id on every line and response header, secrets redacted.
- **Config:** zod-validated environment, fails fast at startup listing every problem without echoing values.
- **Security headers:** helmet (API) and a baseline set on the web app. CORS limited to `WEB_ORIGIN`.
- **Rate limiting:** in-memory per-IP limiter, including unknown routes. **Not suitable for multi-instance
  deployment** (each instance counts separately) — see ADR 0008.
- **Graceful shutdown** on SIGTERM/SIGINT.

## Voice data (privacy requirements to satisfy before launching voice)

For every voice feature, document and implement: where recordings are processed, where they are stored,
who can access them, retention period, user deletion (including derived assets), and every third party that
receives audio. Third-party transcription / ML APIs are **not** to be introduced without consent and
documentation. End-to-end encryption is **not** claimed anywhere and must not be until implemented and tested.

## Deployment (not built)

Target: containerised API + worker + web on a managed platform, managed PostgreSQL, object storage + CDN.
`next.config.ts` already emits `output: "standalone"`. Dockerfiles and CI are the next infrastructure task.

## Identity module (built in Prompt 3)
`apps/api/src/modules/{auth,users,me}` provide accounts, sessions, profiles, follows/blocks and preferences. `auth` owns credentials and sessions; `users` owns profiles and the single access-rule module `visibility.ts`; other modules must call these services, never read their tables. Media goes through an `ObjectStorage` interface (local disk now) and email through an `EmailSender` interface. See [ADR 0011](adr/0011-authentication-and-identity.md) and [identity.md](identity.md).

## Meet module (built in Prompt 4)
`apps/api/src/modules/meet`: `discovery.ts` (eligibility rule, scoring, reasons), `availability.ts` (consent-gated signals), `invitations.ts` (lifecycle, cooldowns, caps), `pair.ts` (cancel-on-block, maintenance), `routes.ts`. See [ADR 0012](adr/0012-meet-discovery-and-invitations.md) and [meet.md](meet.md).

## Talk module (built in Prompt 5)
`apps/api/src/modules/talk`: `service.ts` (conversations, messages, read state, deletion, audio), `groups.ts` (membership and roles), `calls.ts` (call state machine, signaling relay, ICE/TURN credentials, timers), `reports.ts` and `maintenance.ts` (evidence, retention), `hub.ts` (in-memory realtime fan-out, single instance), `routes.ts` (HTTP + the `/v1/realtime` WebSocket). The web app has one `RealtimeProvider` (socket with backoff) and one `CallProvider` (WebRTC) mounted in the root layout. See [ADR 0013](adr/0013-talk-messaging-and-live-calls.md) and [talk.md](talk.md).

## EXPRESS module
`apps/api/src/modules/express`: `access.ts` (the single visibility predicate), `service.ts` (feeds, posts, replies, voice import, video intake and background transcoding, deletion, media), `routes.ts`, `maintenance.ts` (purge and stuck-upload sweep). Shared helpers: `lib/video.ts` (sniff, probe, transcode, bounded job queue), `lib/media.ts` (audio/image processing), `lib/storage.ts` + `lib/storage-s3.ts` (pluggable object storage). The web app adds `/express`, `/express/new` and `/p/[id]`, and shows posts on profiles. See [ADR 0014](adr/0014-express-publishing-and-media.md) and [express.md](express.md).

Engagement (Prompt 7) adds `express/engagement.ts` (reactions, reposts, style reuse, continue privately) and `users/graph.ts` (connection lists). See [ADR 0015](adr/0015-social-graph-and-engagement.md) and [engagement.md](engagement.md).

Discovery (Prompt 8) adds `modules/discover/` (pure `ranking.ts`, `service.ts` for feed/topics/creators/search, `analytics.ts`, `tags.ts`). Rankings are cached in memory and always re-hydrated through the visibility rule. See [ADR 0016](adr/0016-feed-and-discovery.md) and [discovery.md](discovery.md).

Communities and notifications (Prompt 9) add `modules/community/` (membership, service, routes, maintenance) and `modules/notifications/` (`notifier.ts`, `push.ts`, `service.ts`, `routes.ts`, `reminders.ts`, `retention.ts`). Community discussions are ordinary posts with `community_id`, filtered by the single visibility rule. See [ADR 0017](adr/0017-communities-and-notifications.md) and [communities.md](communities.md).

Trust, safety and security hardening (Prompt 10) add `modules/safety/` (`restrictions.ts`, `service.ts`, `routes.ts`), `modules/voice-studio/` (engine tokens), `discover/product-metrics.ts`, a staff CLI (`scripts/staff.ts`), and web pages `/staff`, `/appeal`, `/settings/standing`. The voice engine now authenticates callers with API-minted HMAC tokens, and the web app sends a nonce CSP. See [ADR 0018](adr/0018-trust-safety-and-security-hardening.md), [trust-and-safety.md](trust-and-safety.md), [security-review.md](security-review.md), [privacy-compliance.md](privacy-compliance.md), [performance.md](performance.md), [cost-model.md](cost-model.md), [analytics.md](analytics.md), [user-testing-plan.md](user-testing-plan.md), [production-readiness.md](production-readiness.md) and [launch-report.md](launch-report.md).
