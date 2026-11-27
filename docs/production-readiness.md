# Production readiness

> **No deployment was performed and none may happen without explicit authorization from the project owner.** There is no Dockerfile, CI pipeline, staging or production environment in this repository, and no infrastructure was provisioned. This is a checklist and a runbook draft; items marked ☐ are not done.

## 1. Target shape (modular monolith, ADR 0001)
Web (Next.js, Node) · API (Fastify, Node ≥ 22, one process per instance) · Voice engine (Python, **private network only**) · PostgreSQL 16 · private S3-compatible bucket · TURN server for calls · SMTP provider. Terminate TLS at a proxy/CDN; serve web and API same-site over HTTPS.

## 2. Environment checklist (names from `.env.example`)
| Variable | Production requirement |
|---|---|
| `NODE_ENV=production` | Enables env validation (the API refuses to start if anything below is missing) |
| `DATABASE_URL` | Managed Postgres with TLS; least-privilege role; migration role separate if possible |
| `WEB_ORIGIN` | Exact HTTPS origin(s) (array); CSRF depends on it |
| `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_VOICE_ENGINE_URL` | **Build-time**; rebuild web when they change; CSP connect-src follows them |
| `TRUST_PROXY=true` | Only behind a proxy you control (rate limits and IP truncation use it) |
| `EMAIL_TRANSPORT=smtp`, `SMTP_URL`, `EMAIL_FROM` | Required; `log` is dev-only. ☐ verify against the real provider (TLS, SPF/DKIM/DMARC) |
| `STORAGE_DRIVER=s3` + `S3_*` | **Private** bucket, no public ACL, server-side encryption, lifecycle rules. ☐ verify against the real provider |
| `VOICE_ENGINE_URL`, **`VOICE_ENGINE_AUTH_SECRET`**, `VOICE_ENGINE_REQUIRE_AUTH=true` | Secret ≥ 32 random chars, identical on API and engine. Engine port never public (blocker S6) |
| `TURN_*` | A real TURN service with short-lived credentials. ☐ verify calls across NATs |
| `VAPID_*` | Optional; push stays off without them. ☐ unverified against real push services |
| `RATE_LIMIT_*`, `AUTH_RATE_LIMIT_SCALE` | Do not set `RATE_LIMIT_DISABLED` (test only). Needs Redis before >1 instance |
| Secrets | Held in the host's secret manager; none in git; rotation plan ☐ |

## 3. Database migrations
1. Take a backup/snapshot (§4). 2. Run `pnpm --filter @veya/api db:migrate` against the target (idempotent; Drizzle journal). 3. Deploy the new API. 4. Verify `/health` and a smoke test.
Rules: migrations are additive and forward-compatible with the previous app version for one release (expand → deploy → contract). **Migration `0009_safety.sql` (this release)** adds tables `user_mutes`, `moderation_actions`, `appeals`; columns `users.staff_role`, `users.suspended_until`; `reports.priority/resolved_by/resolved_at` + `reports_queue_idx`; widens `posts.status`. Existing rows get defaults; **existing reports default to priority `normal`** (re-rank manually if needed). Rollback for 0009 = restore from backup or drop the new objects after reverting the app (no data other than moderation records is lost); no automated down-migration exists.

## 4. Backups
☐ Not configured. Required: PITR or daily snapshots of Postgres (RPO ≤ 24 h, target 15 min), bucket versioning or replication, **restore drill performed and timed** (not yet done), backups encrypted, retention period stated in the privacy notice (deleted data lives in backups until they roll off). Engine data directory is disposable except saved studio items (move to the bucket or accept loss).

## 5. Monitoring and error reporting
Existing: pino JSON logs with request ids; `/health` (DB check). ☐ Missing: log shipping, uptime probe, error tracker (e.g. Sentry — no SDK installed), metrics/alerts (latency, 5xx rate, DB connections, disk, engine queue depth, WebSocket count), TURN usage alert, cost alerts. Alert on: 5xx > 1%, p95 latency, open urgent reports older than SLA, purge job failure, disk usage of the engine volume.

## 6. Scheduled jobs (must be scheduled — nothing schedules itself)
`pnpm --filter @veya/api purge` daily (account purge, report evidence retention, suspension expiry, removed-post deletion, moderation records); `reminders` per its doc; `metrics` weekly to a private location. Alert on non-zero exit.

## 7. Deployment procedure (draft, for the owner to approve)
1. Build: `pnpm install --frozen-lockfile && pnpm check` (CI to be created). 2. Build artefacts: `apps/api/dist/server.js`; `next build`; engine from `services/voice-engine`. 3. Backup → migrate → deploy API → deploy engine → deploy web → smoke test (register, login, post, voice message, report, staff queue, call) → watch dashboards 30 min. 4. Grant first staff: `pnpm staff grant <username> admin` on a host with DB access.

## 8. Rollback
App: redeploy the previous artefact (keep last 3). Web `NEXT_PUBLIC_*` are baked into the build — roll back the build, not the env. DB: only forward-compatible migrations are shipped, so the previous app runs on the new schema; if a migration itself is faulty, restore from the pre-migration snapshot (data written since is lost — accept only for severe failure). Feature flags do not exist; disable a feature by route-level change or config.

## 9. Terms / privacy documentation checklist
☐ Terms of Service ☐ Privacy Policy ☐ Community Guidelines (what is removed, restriction/suspension ladder, how to appeal) ☐ Cookie/storage notice ☐ Contact + abuse address ☐ Data export & deletion procedure ☐ Law-enforcement policy ☐ Child-safety escalation runbook ☐ Vendor DPAs ☐ Legal review of drafts (age 16 gate). See privacy-compliance.md.

## 10. Launch checklist
**Blockers (must be done):** B1 legal review + published Terms/Privacy/Guidelines · B2 child-safety/CSAM reporting procedure and a staffed moderation rota with an urgent-queue SLA · B3 engine secret + private network + REQUIRE_AUTH · B4 real SMTP verified · B5 real object storage verified · B6 backups with a tested restore · B7 monitoring + error tracking + alerts · B8 purge/reminders scheduled · B9 data export (GDPR/UK/Kenya/CCPA access) · B10 TURN verified in real networks, real-device (iOS Safari, low-end Android) test pass · B11 Redis for rate limits/realtime if running >1 instance · B12 load test at the planned pilot size.
**Strongly recommended:** search P1 fix before 10k users; per-user engine quotas; 2FA; CAPTCHA/abuse throttles on registration; proactive detection for known-illegal media; staff tooling (search, assignment, SLA); status page; user pilot (user-testing-plan.md).
**Go/no-go:** the owner signs off after B1–B12 evidence is attached. Do not deploy without explicit authorization.
