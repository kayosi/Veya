# VEYA

> Your voice. Your world.

VEYA is a global social network for **meeting** people, **talking** naturally and **expressing** yourself with natural or musical voice, text and video.

**Journey:** Discover → Meet → Talk → Express → Connect again.

## Status — please read

This repository is the **foundation plus one prototype: the Musical Voice Engine**. Accounts, profiles, people discovery and invitations exist; messaging, live 1:1 calls and public posting now exist (see below); communities, notifications and prompts now exist (see below); a staff moderation console does not.

| Area | State |
| --- | --- |
| Monorepo, TypeScript strict, lint, tests | **Working** |
| Design tokens (WCAG-tested), logo set, app icon | **Working** |
| Web app shell, theme (light/dark/system), reusable components, `/design` preview | **Working** |
| API (Fastify): health/readiness, error contract, validation helper, rate limit, CORS, security headers, request ids, structured logs | **Working** |
| PostgreSQL + Drizzle migrations | **Working** (tested against real Postgres) |
| **MEET:** explainable people discovery, consent-based availability, invitations with anti-harassment limits | **Working**, tested (55 API + 8 web tests, browser-run); see [meet](docs/meet.md) |
| Authentication, sessions, email verification, password recovery, onboarding, profiles, follow/block, privacy preferences, account deletion | **Working**, tested; SMTP, S3 storage, 2FA and legal text still to do — see [identity](docs/identity.md) |
| **TALK:** private messages (text, natural and musical voice), small groups, read status, block/report, **live 1:1 voice calls (WebRTC)** with mute, reconnect, quality indicator, missed calls and history | **Working**, tested (51 API integration tests incl. real WebSocket clients; 28/28 checks with two real browsers). Calls verified on one machine only — **no TURN, internet or mobile test**; no group calls, no push notifications, **no end-to-end encryption**; see [talk](docs/talk.md) |
| **ENGAGEMENT:** reactions, reposts, reply policy, reply spam guards, challenges, active conversations, "continue privately" (consent-based), musical style reuse, followers / following / mutuals | **Working**, tested (17 API integration tests, web unit, 30/30 real-browser checks with the real engine). Collaborative musical expressions deliberately **not built**; see [engagement](docs/engagement.md) |
| **DISCOVERY:** ranked For you / Popular feeds with visible reasons, kind filters, hashtags and topic pages, Explore (trending topics, new voices), search (people, topics, posts), privacy-minimal analytics and author insights | **Working**, tested (33 API discovery tests incl. query-plan/perf, web unit, 27/27 real-browser checks). Ranking unvalidated with real users; see [discovery](docs/discovery.md) |
| **EXPRESS:** voice posts (natural or musical from the engine, preview first), text posts with drafts and photo, video posts (upload, progress, transcode, poster), threaded voice/text replies, audiences, chronological feeds, delete, report | **Working**, tested (API integration incl. real ffmpeg video, web unit, 31/31 real-browser checks incl. the real voice engine). S3 adapter **tested only against a stub**; no captions/transcripts, no resumable upload, in-process video queue; see [express](docs/express.md) |
| **COMMUNITIES & NOTIFICATIONS:** public/private communities and capped conversation spaces with roles and a moderation log, asynchronous voice/musical discussions, in-app notification centre with preferences, daily prompt and weekly musical challenge, opt-in reminders, retention metrics | **Working**, tested (43 new API tests, 12 web tests, 38/38 real-browser checks). **Push is off without VAPID keys and verified only against a fake push service**; no live audio; community moderators have no report queue; retention unvalidated; see [communities](docs/communities.md) |
| Staff moderation console | **Not built** |
| **Musical Voice Engine** (`services/voice-engine`, Python): Natural / Melodic / Rhythmic / Harmonized, A/B compare, keep/reject, `/voice` page | **Working prototype, objectively measured, NOT validated with people.** Local-only, no auth. Read the [technical assessment](docs/voice-engine/technical-assessment.md) |
| Real-time voice (WebRTC) | **1:1 working** (unprocessed by design); **group calls not built** — see [talk](docs/talk.md#live-group-calls-not-built-evaluation) |
| Object storage | Local disk by default; **S3-compatible adapter implemented, unverified against a real bucket**. Redis and TURN server: not deployed (coturn is configured by env only) |
| Dockerfiles / CI / production deployment | **Not built** |

The waveforms on the home and `/design` pages are visual placeholders. The only place audio is recorded or played is the `/voice` prototype, which needs the voice engine running (`pnpm voice:setup`, `pnpm voice:dev`) and sends audio only to that local service.

## Repository layout

```
apps/
  api/            Fastify + Drizzle modular monolith (TypeScript)
  web/            Next.js 16 / React 19 mobile-first web app
packages/
  design-tokens/  Colours, type, spacing, motion, logo geometry, contrast checks → tokens.css
  shared/         zod schemas shared by API and clients (error contract, health, primitives)
services/
  voice-engine/   Musical Voice Engine prototype (Python, FastAPI): DSP, eval harness, tests
brand/            Generated logo / app-icon SVGs and PNGs (source of truth is design-tokens)
apps/web/src/styles/   tokens.css (generated) + theme.css (base theme)
apps/web/public/brand/ Logo files served by the web app (generated)
docs/             Architecture, data architecture, design system, risks, ADRs
scripts/          DB init, brand rasterization
```

## Local setup

Requirements: **Node ≥ 22.12**, **pnpm 10** (`corepack enable`), and **PostgreSQL 16** (Docker or local).

```bash
pnpm install
cp .env.example .env

# 1. Database (Docker). Skip if you run Postgres yourself and edit DATABASE_URL.
pnpm db:up
pnpm db:migrate

# 2. Run API (http://localhost:4000) and web (http://localhost:3000)
pnpm dev
```

Open <http://localhost:3000>. The "Build status" panel calls the real API `/ready` endpoint
(browser → API → database). `/design` shows the design system.

If you use your own Postgres instead of Docker, create the role/databases yourself:

```sql
CREATE ROLE veya WITH LOGIN PASSWORD 'veya_dev_password' CREATEDB;
CREATE DATABASE veya OWNER veya;
CREATE DATABASE veya_test OWNER veya;
```

### Commands

| Command | What it does |
| --- | --- |
| `pnpm dev` | API + web in watch mode |
| `pnpm check` | lint + typecheck + tests + build (run before committing) |
| `pnpm test` | all tests |
| `pnpm lint` / `pnpm lint:fix` | Biome |
| `pnpm db:generate` | Generate a SQL migration from schema changes |
| `pnpm db:migrate` | Apply migrations to `DATABASE_URL` |
| `pnpm brand:build` | Regenerate `tokens.css` and brand SVGs from `design-tokens` |
| `pnpm brand:rasterize` | Regenerate PNG icons (needs `rsvg-convert`) |
| `pnpm voice:setup` | Create the Python venv for the voice engine and install it (Python ≥ 3.11, FFmpeg required) |
| `pnpm voice:dev` | Run the voice engine on http://localhost:4100 |
| `pnpm voice:test` | Voice engine tests (pytest) |
| `pnpm voice:eval` | Objective evaluation: corpus, metrics, latency, hostile inputs |

### Running tests

`TEST_DATABASE_URL` (in `.env`) must point at a **disposable** database whose name ends in `_test`;
the test helper refuses anything else. Without it, the 8 database integration tests are **skipped**
(the rest still run). Current counts: design-tokens 59, shared 5, api 217, web 53; voice engine 44 (pytest).

## Manual configuration

- Copy `.env.example` → `.env` (never commit `.env`).
- `WEB_ORIGIN` must exactly match the web app's origin or the browser will block API calls (CORS).
- `NEXT_PUBLIC_API_URL` is read at **build time** by Next.js — rebuild the web app if it changes.
- Behind a load balancer set `TRUST_PROXY=true`, otherwise rate limiting sees the proxy's IP.
- Voice engine: Python ≥ 3.11 and `ffmpeg`/`ffprobe` on PATH; copy the `VOICE_ENGINE_*` / `NEXT_PUBLIC_VOICE_ENGINE_URL` values from `.env.example`. The engine has no authentication and must stay on localhost.
- Express: ffmpeg with libx264/AAC on the API host; `VIDEO_CONCURRENCY`, `STORAGE_DRIVER`/`S3_*`; see [docs/express.md](docs/express.md#manual-configuration).
- Identity: SMTP, HTTPS same-site hosting, storage and purge scheduling — see [docs/identity.md](docs/identity.md).

## Documentation

- [Architecture](docs/architecture.md)
- [Data architecture & migration strategy](docs/data-architecture.md)
- [Brand guidelines](docs/BRAND_GUIDELINES.md)
- [Design system](docs/DESIGN_SYSTEM.md)
- [Logo specification](docs/LOGO_SPECIFICATION.md)
- [Musical voice engine: setup, API, assessment, research, privacy, listening protocol](docs/voice-engine/README.md)
- [Identity, privacy and limitations](docs/identity.md)
- [MEET: discovery and invitations](docs/meet.md)
- [TALK: messaging, groups, live calls, cost and test results](docs/talk.md)
- [EXPRESS: posts, replies, media, privacy, limits and test results](docs/express.md)
- [Social graph and engagement: rules, privacy matrix, anti-abuse, musical interaction](docs/engagement.md)
- [Feed, discovery, search and analytics: ranking weights, privacy matrix, performance](docs/discovery.md)
- [Communities, spaces, notifications, prompts and retention: permissions, push honesty, limits](docs/communities.md)
- [Trust & safety: tools, staff roles, appeals, what is not built](docs/trust-and-safety.md)
- [Security review: findings and verified controls](docs/security-review.md)
- [Privacy, data map and legal checklist (not verified compliant)](docs/privacy-compliance.md)
- [Performance findings (measured vs not measured)](docs/performance.md)
- [Operating cost model (estimates)](docs/cost-model.md)
- [Analytics definitions](docs/analytics.md)
- [Real-user validation plan](docs/user-testing-plan.md)
- [Production readiness and launch checklist](docs/production-readiness.md)
- [Launch readiness report](docs/launch-report.md)
- [Free pilot on Render + Neon (preparation, not deployed)](docs/deploy/render-neon.md)
- [Technical risks](docs/risks.md)
- [Architecture decision records](docs/adr/)
- [Repository audit](docs/repository-audit.md)
