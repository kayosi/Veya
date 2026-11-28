# Free pilot on Render + Neon (preparation only)

> **Nothing has been deployed.** These files prepare a small, closed web-app pilot. Creating the Render Blueprint starts builds and deploys: do that only when you decide to. Everything marked **unverified** could not be exercised from the build environment (no access to Render, Neon, an S3 provider or an SMTP provider, and base images for `docker build` could not be pulled).

## 0. Read this first: three things that decide whether the pilot works

1. **You need a domain you own (cost: a domain registration, typically a few dollars to ~$15 per year; price varies by TLD, not verified).** Web, API and voice engine must be subdomains of the *same* domain (`app.`, `api.`, `voice.`). On the default `*.onrender.com` addresses the browser treats the three services as different sites, so VEYA's `SameSite=Lax` session cookie is never sent to the API and **sign-in and realtime do not work**. (I did not find a code-only workaround that keeps WebSockets working; it would be a redesign.) **I did not add a paid service: approve the domain cost before continuing.**
2. **Free web services cannot send email over SMTP ports 25, 465 or 587** (Render blocks them on the free plan; confirm on Render's changelog/docs). VEYA has only an SMTP email adapter, so use an SMTP provider that accepts another port (many offer 2525) and verify it works. People cannot verify their email, so cannot use the app, until this works. An HTTPS email-API adapter does not exist; adding one is a small code change I did not make without your approval.
3. **Free services sleep, restart and lose local files, and there is no TURN relay.** Live calls will not be dependable; treat calls as untested in this environment. Voice messages, feeds, profiles, messaging and the safety tools are the realistic things to pilot.

## 1. Topology

| Service | Render name | Type / plan | Public? | Image | Port |
|---|---|---|---|---|---|
| Web (Next.js, standalone) | `veya-web` | Web service, **free** | Yes: `https://app.<domain>` | `deploy/web.Dockerfile` | 10000 |
| API (Fastify, REST + `/v1/realtime` WebSocket) | `veya-api` | Web service, **free** | Yes: `https://api.<domain>` | `deploy/api.Dockerfile` (+ ffmpeg) | 10000 |
| Voice engine (Python + ffmpeg) | `veya-voice` | Web service, **free** | Yes: `https://voice.<domain>`, **token-protected** | `deploy/engine.Dockerfile` | 10000 |
| PostgreSQL | Neon project | External, free | No | n/a | n/a |
| Object storage | S3-compatible bucket (e.g. Cloudflare R2 or Backblaze B2) | External, free tier | No (private bucket) | n/a | n/a |
| Email | SMTP provider on a non-blocked port | External | No | n/a | n/a |
| Scheduled jobs | GitHub Actions (`.github/workflows/scheduled-jobs.yml`) | External, free | No | n/a | n/a |

The browser talks to the engine **directly** (it uploads recordings with a short-lived token the API mints), so the engine cannot be hidden on a private network. Render's private networking is not available to free services, so the engine is protected by its own authentication, not by the network: it refuses to start without a 32+ character secret (`VOICE_ENGINE_REQUIRE_AUTH=true`), rejects every unauthenticated or forged request (tested: 401), scopes every recording to its owner (another person's token gets 404), and only answers CORS for the web origin. Its internal port is not exposed beyond what Render's proxy publishes.

## 2. Files created or changed

| File | What |
|---|---|
| `deploy/api.Dockerfile`, `deploy/web.Dockerfile`, `deploy/engine.Dockerfile` | One image per service, built from the repo root context |
| `.dockerignore` | Keeps `.env`, `node_modules`, docs, scripts and local state out of every image |
| `render.yaml` | Blueprint: 3 free Docker web services in Frankfurt; secrets are `sync: false` (typed in the dashboard) |
| `.github/workflows/scheduled-jobs.yml` | Daily `purge` and `reminders` (free Render has no cron) |
| `apps/web/src/app/healthz/route.ts` | Liveness for the web service |
| `apps/api/src/db/migrate.ts` | Now prints the target host/database (never the credentials) before migrating |
| `docs/deploy/render-neon.md` | This guide |

Existing health endpoints: API `GET /health` (liveness) and `GET /ready` (checks the database); engine `GET /health`. **Render checks `/health`, not `/ready`**, because `/ready` queries Neon and would keep its compute awake all month.

## 3. Free-tier limitations (be honest with testers)

* **Render free services sleep after ~15 minutes without traffic** and take roughly a minute to wake (first request is slow or times out). They can also restart at any time. Cold start chains: web → API → engine → Neon.
* **Free instance-hours are shared across the workspace** (about 750 per month, verify current numbers). Three services awake around the clock would need ~2,200 hours, so expect them to run out under steady use; sleeping when idle is what makes it fit.
* **No persistent disk on free web services.** Recordings and media must go to the S3 bucket (`STORAGE_DRIVER=s3`, set in the Blueprint). The engine keeps *unsaved* recordings 60 minutes and *saved studio items* only in `/data`, which is **lost on every restart or sleep**; people can lose saved studio presets/recordings. Voice messages already sent are stored through the API in the bucket.
* **Neon free** has monthly compute-hour and storage quotas and suspends the compute after a few minutes idle (the first query then takes extra time). Check the current numbers on Neon's pricing page.
* **No TURN relay**: only the public STUN server `stun:stun.l.google.com:19302` (Google receives participants' IP addresses). Calls work only when peers can connect directly; many mobile and corporate networks cannot. For a real test, add a TURN service (`TURN_URLS`, `TURN_SECRET`, `TURN_TTL_SECONDS` are supported by the API) such as a self-hosted coturn on a free VM or a hosted TURN with a free tier. **Cost to be confirmed and approved before use.**
* **Rate limiting and the realtime hub are in-memory**: fine with one instance of each (the free plan), not with more.
* **Scheduled jobs** run on GitHub Actions: delayed by minutes, can be skipped under GitHub load, disabled after 60 days of repository inactivity.
* 0.1 CPU / 512 MB per service: the voice engine and video transcoding are slow (one job at a time, short queue) and may run out of memory on long clips.

## 4. Accounts you must create (all free tiers; verify current terms)

1. **Domain** with DNS you control (see §0).
2. **Neon** project, region **AWS Europe (Frankfurt)** to match Render's `frankfurt`.
3. **S3-compatible bucket**, private, no public access, with an access key limited to that bucket (R2 or B2 are the common free options; some providers ask for a payment method even on the free tier).
4. **SMTP provider** that accepts a non-blocked port, a verified sender address/domain with SPF/DKIM.
5. **GitHub repository** (already used for the code) for the scheduled workflow.

## 5. Environment-variable matrix

"Secret" values are typed only into the Render dashboard (or GitHub Actions secrets for the workflow). **None of them belongs in git, Docker images or documentation.** In the Blueprint, `sync: false` values are asked for when the Blueprint is created.

| Variable | Service(s) | Purpose | Secret? | Where the value comes from |
|---|---|---|---|---|
| `NODE_ENV=production` | api, web | Turns on production validation (API refuses to start with unsafe settings) | No | Blueprint |
| `API_HOST=0.0.0.0`, `API_PORT=10000` | api | Bind address/port for Render's proxy | No | Blueprint |
| `LOG_LEVEL=info` | api | Log verbosity (logs redact cookies, authorization, passwords, tokens) | No | Blueprint |
| `TRUST_PROXY=true` | api | Read client IP from Render's proxy (rate limits, session IP) | No | Blueprint |
| `DATABASE_URL` | api | **Neon pooled** connection string (`-pooler` host) | **Yes** | Neon dashboard → Connect → pooled |
| `WEB_ORIGIN` | api, voice | Exact web origin (`https://app.<domain>`): CORS, CSRF, WebSocket origin | No | Your domain |
| `EMAIL_TRANSPORT=smtp` | api | Production requires smtp | No | Blueprint |
| `SMTP_URL` | api | `smtp://user:pass@host:2525` (a port other than 25/465/587) | **Yes** | SMTP provider |
| `EMAIL_FROM` | api | Sender, e.g. `VEYA <no-reply@<domain>>` | No | Your domain |
| `STORAGE_DRIVER=s3` | api | Never use the local disk on Render | No | Blueprint |
| `S3_BUCKET`, `S3_ENDPOINT`, `S3_REGION=auto`, `S3_PREFIX=pilot/` | api | Bucket coordinates (R2: `https://<account>.r2.cloudflarestorage.com`) | No | Storage provider |
| `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | api | Bucket credentials (read by the AWS SDK default chain) | **Yes** | Storage provider |
| `VOICE_ENGINE_URL` | api | Public URL of the engine (`https://voice.<domain>`) | No | Your domain |
| `VOICE_ENGINE_AUTH_SECRET` | api **and** voice | Signs per-person engine tokens. **Identical on both**, 32+ chars | **Yes** | `openssl rand -hex 32` (generate once, paste twice) |
| `VOICE_ENGINE_REQUIRE_AUTH=true` | voice | Engine refuses to start without the secret | No | Blueprint |
| `VOICE_ENGINE_HOST/PORT/DATA_DIR`, `_CONCURRENCY=1`, `_MAX_QUEUE=2`, `_JOB_TIMEOUT_S=60`, `_TTL_MINUTES=60` | voice | Bind address, scratch dir, small-instance limits | No | Blueprint |
| `STUN_URLS` | api | Public STUN (see TURN limitation) | No | Blueprint |
| `VIDEO_CONCURRENCY=1`, `VIDEO_QUEUE_MAX=2` | api | Keep ffmpeg within 512 MB | No | Blueprint |
| `NEXT_PUBLIC_API_URL` | web | API URL **compiled into the browser bundle at build time** | No (public) | Your domain |
| `NEXT_PUBLIC_VOICE_ENGINE_URL` | web | Engine URL, also compiled in at build time | No (public) | Your domain |
| GitHub Actions secrets: `DATABASE_URL`, `WEB_ORIGIN`, `SMTP_URL`, `EMAIL_FROM`, `S3_BUCKET`, `S3_ENDPOINT`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | workflow | Same meaning as above, for `purge`/`reminders` | Yes (except origin/bucket/from) | Same sources |
| Not set (optional, off): `VAPID_*` (web push), `TURN_*` | api | Push and TURN | n/a | n/a |

If `NEXT_PUBLIC_*` values change, the **web service must be rebuilt** (Manual Deploy → Clear build cache & deploy).

## 6. Neon: exact procedure

Goal: create a **new** database and migrate **only that**. Never point these commands at your local or any existing database.

1. Neon console → New project → region *AWS Europe (Frankfurt)* → create. Copy two strings from **Connect**: **Direct** (host without `-pooler`) and **Pooled** (host with `-pooler`).
2. In each string remove `&channel_binding=require` if present (the Node driver is not known to support it: unverified) and keep `sslmode=require`.
3. In a fresh terminal on your computer (so no old variable leaks in):
   ```bash
   unset DATABASE_URL
   export NEON_DIRECT_URL='postgres://…direct…?sslmode=require'
   psql "$NEON_DIRECT_URL" -c "select current_database(), inet_server_addr()"   # must be the NEW Neon database; expect no tables yet: \dt
   ```
   Stop if the host is not your Neon host.
4. Migrate with the **direct** string (migrations use one connection and should not go through the pooler):
   ```bash
   DATABASE_URL="$NEON_DIRECT_URL" pnpm --filter @veya/api db:migrate
   ```
   The command prints `Migrating <host>/<database> ...`. Check the host is the Neon one **before** it proceeds, then `Migrations applied.` (a shell variable always wins over the repo's `.env`; verified locally: the command migrated the database named in the variable, not the one in `.env`).
5. Verify (expected: 10 migrations, `0000`–`0009`; the safety tables exist):
   ```bash
   psql "$NEON_DIRECT_URL" -Atc "select count(*) from drizzle.__drizzle_migrations" \
     -c "select to_regclass('public.moderation_actions'), to_regclass('public.appeals'), to_regclass('public.user_mutes')"
   ```
6. Runtime uses the **pooled** string in `DATABASE_URL` on Render. The API uses node-postgres without prepared statements and takes only transaction-scoped locks, which is compatible with Neon's pooler in transaction mode. **Not exercised against Neon.**
7. First moderator (after the site is up): register the account in the web app, verify its email, then:
   ```bash
   DATABASE_URL="$NEON_DIRECT_URL" pnpm --filter @veya/api staff grant <username> admin
   DATABASE_URL="$NEON_DIRECT_URL" pnpm --filter @veya/api staff list
   ```
8. Migrations are never run by Render (free plan has no pre-deploy command). Run step 4 yourself **before** deploying a version that adds a migration.

## 7. Render dashboard: exact setup (when you decide to deploy)

1. Generate the shared engine secret once: `openssl rand -hex 32` (keep it in a password manager).
2. Buy the domain; add DNS later (step 6). Decide the three hostnames: `app.<domain>`, `api.<domain>`, `voice.<domain>`.
3. Render → **New → Blueprint** → connect the GitHub repo → branch → file `render.yaml`. It lists three services; auto-deploy is **off** for all.
4. When prompted, enter the `sync: false` values from §5 (`WEB_ORIGIN=https://app.<domain>`, `NEXT_PUBLIC_API_URL=https://api.<domain>`, `NEXT_PUBLIC_VOICE_ENGINE_URL=https://voice.<domain>`, `VOICE_ENGINE_URL=https://voice.<domain>`, `DATABASE_URL` pooled, SMTP, S3, secret ×2). Create.
5. If the dashboard cannot read the Blueprint, create each service manually: **New → Web Service → Docker**, *Dockerfile Path* `./deploy/<name>.Dockerfile`, *Docker Build Context Directory* `.` (repository root), *Instance type* Free, *Region* Frankfurt, *Health Check Path* `/health` (api, voice) or `/healthz` (web), then add the variables from §5.
6. For each service: **Settings → Custom Domains** → add `app.`/`api.`/`voice.<domain>` → create the CNAME records Render shows at your DNS provider → wait for the certificate. (Whether the free plan supports custom domains should be confirmed in Render's docs; I believe it does.)
7. Deploy order: `veya-voice` → `veya-api` → `veya-web` (web last because it bakes in the API/engine URLs). Watch each build log. Never paste secrets into logs or screenshots.
8. GitHub repo → Settings → Secrets and variables → Actions → add the secrets listed in §5, then run **Actions → Scheduled jobs → Run workflow** once and read the log.

## 8. Smoke test after deploying (all unverified until then)

Wake all three services (open each `/health` or `/healthz`) → register → receive the verification email → sign in → complete onboarding → send a voice message (uploads to the bucket; check the object appears) → open the voice studio (token fetched from the API, engine reached from the browser) → report a profile → grant yourself `admin` → open `/staff`. Check the browser console for CSP errors. Then run `pnpm --filter @veya/api metrics` against the Neon direct URL.

## 9. Rollback

Render keeps previous deploys: *Deploys → Rollback* on the service. The database only moves forward: keep migrations additive, and if one is faulty restore from a Neon branch/point-in-time restore (check the free-tier history window) or recreate the pilot database; a pilot database is disposable. Rolling back the web service rolls back its baked-in URLs too.

## 10. Test results (this preparation)

| Check | Result |
|---|---|
| `pnpm check` (biome, tsc, all tests, builds) | Pass after the last change: API 435, web 122, design-tokens 59, shared 10 tests |
| API image steps reproduced locally outside Docker (frozen-lockfile install → build → `pnpm deploy --prod --legacy`) | Pass; production-like start with the Blueprint's variables: `/health` and `/ready` OK |
| Engine installed non-editable into a clean venv as the Dockerfile does, started with production-like variables | Pass: refuses to start without the secret; `/health` OK; unauthenticated, forged-token requests 401; CORS only for the web origin |
| API → engine authentication path | Pass: API-minted token accepted by the engine; another person's token gets 404; owner reads 200; signed-out caller gets no token |
| API production refusals | Pass: refuses to start without `VOICE_ENGINE_AUTH_SECRET`, or with the `log` email transport |
| CSRF/CORS/WebSocket origin | Pass: foreign origin refused (403) on unsafe requests, CORS and the WebSocket; no session = 401; web origin connects. Cookie flags `HttpOnly; Secure; SameSite=Lax` |
| Web standalone server | Pass: `/healthz` OK, CSP built from the build-time URLs, bundle contains the API URL and no localhost fallback |
| Migrations from empty database | Pass: 10 migrations, safety tables present (local PostgreSQL 16, not Neon) |
| Logs scanned for secret, password, SMTP credentials, cookies, bearer tokens | None found |
| **`docker build` of the three images** | **Not run**: the sandbox could not pull base images. The Dockerfiles are untested as images; the equivalent steps above passed |
| Render Blueprint syntax | Checked as valid YAML and against Render's documented field names; **not validated by Render** |
| Neon (pooler, SSL, `channel_binding`), real SMTP, real S3/R2, GitHub Action, Render free-plan limits | **Unverified**: no access |

## 11. Known limitations and unresolved blockers

1. **Domain required** (§0.1): cookie model. Not solved without one.
2. **Email**: SMTP-only adapter vs Render's blocked ports; provider must offer an allowed port (§0.2).
3. **Calls**: no TURN, free services sleep; not dependable.
4. **Saved voice-studio items are lost** when the engine restarts.
5. **Engine is public** (token-protected). Anyone can hit it; unauthenticated requests are rejected but not rate-limited at the engine; a determined flood could use up the free instance.
6. Everything in `docs/launch-report.md` still applies (legal documents, child-safety procedure, moderation staffing, data export, backups, monitoring). A *closed* pilot with invited, informed testers is the appropriate scope.
7. `setuptools<81` is pinned by the engine because `pyworld` still imports `pkg_resources`; revisit when upgrading.
8. No end-to-end encryption exists or is claimed.
