# VEYA

> Your voice. Your world.

VEYA is a global social network for **meeting** people, **talking** naturally and **expressing** yourself with natural or musical voice, text and video.

**Journey:** Discover → Meet → Talk → Express → Connect again.

## Status — please read

This repository is the **foundation only**. No social feature exists yet.

| Area | State |
| --- | --- |
| Monorepo, TypeScript strict, lint, tests | **Working** |
| Design tokens (WCAG-tested), logo set, app icon | **Working** |
| Web app shell, theme (light/dark/system), reusable components, `/design` preview | **Working** |
| API (Fastify): health/readiness, error contract, validation helper, rate limit, CORS, security headers, request ids, structured logs | **Working** |
| PostgreSQL + Drizzle migrations; `users` and `profiles` tables with constraints | **Working** (tested against real Postgres) |
| Authentication / accounts | **Not built** (decision deferred — ADR 0006) |
| Discovery, follows, messaging, voice, posts, feeds, notifications, moderation | **Not built** |
| Real-time voice (WebRTC), musical voice processing | **Not built** (feasibility work is a later milestone) |
| Object storage / media pipeline, Redis, TURN server | **Not built** (not started in docker-compose until used) |
| Dockerfiles / CI / production deployment | **Not built** |

The waveforms on the home and `/design` pages are visual placeholders. **No audio is recorded or played.**

## Repository layout

```
apps/
  api/            Fastify + Drizzle modular monolith (TypeScript)
  web/            Next.js 16 / React 19 mobile-first web app
packages/
  design-tokens/  Colours, type, spacing, motion, logo geometry, contrast checks → tokens.css
  shared/         zod schemas shared by API and clients (error contract, health, primitives)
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

### Running tests

`TEST_DATABASE_URL` (in `.env`) must point at a **disposable** database whose name ends in `_test`;
the test helper refuses anything else. Without it, the 8 database integration tests are **skipped**
(the rest still run). Current counts: design-tokens 59, shared 5, api 23, web 24.

## Manual configuration

- Copy `.env.example` → `.env` (never commit `.env`).
- `WEB_ORIGIN` must exactly match the web app's origin or the browser will block API calls (CORS).
- `NEXT_PUBLIC_API_URL` is read at **build time** by Next.js — rebuild the web app if it changes.
- Behind a load balancer set `TRUST_PROXY=true`, otherwise rate limiting sees the proxy's IP.
- Nothing else requires accounts, API keys or third-party services at this stage.

## Documentation

- [Architecture](docs/architecture.md)
- [Data architecture & migration strategy](docs/data-architecture.md)
- [Brand guidelines](docs/BRAND_GUIDELINES.md)
- [Design system](docs/DESIGN_SYSTEM.md)
- [Logo specification](docs/LOGO_SPECIFICATION.md)
- [Technical risks](docs/risks.md)
- [Architecture decision records](docs/adr/)
- [Repository audit](docs/repository-audit.md)
