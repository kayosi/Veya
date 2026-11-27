# Security review (Prompt 10)

Method: read the code, ran tests, and exercised the running stack. "Verified" = a test or run proved it in this repo. Nothing here is a penetration test or third-party audit.

## Findings
| # | Finding | Severity | Status |
|---|---|---|---|
| S1 | **Voice engine had no ownership model**: any client that could reach :4100 could list/download/process/save any recording, and the API's saved-id imports trusted the engine. | High (launch blocker in a networked deployment) | **Fixed + tested**: HMAC owner tokens, owner-scoped store, API mints tokens (30 min browser / 2 min server), `?token=` for media GETs, production env validation, `REQUIRE_AUTH` startup refusal. Tests: engine pytest (token round-trip, scoping, refuses to start), `voice-studio.test.ts`, web `voice.test.ts`. |
| S2 | Web app had no Content-Security-Policy. | Medium | **Fixed + browser-verified**: nonce CSP in `proxy.ts`; `e2e-safety.cjs` asserts the header has a nonce, no `unsafe-inline` for scripts, and no CSP violations on the pages exercised (home, profile, standing, staff, login, appeal). Not exercised: every page, and Safari/Firefox. |
| S3 | Reports could not be acted on; no audit trail. | Medium | **Fixed** (ADR 0018). |
| S4 | A removed post could still be visible to its author. | Low | **Fixed** (`visibleSql`). |
| S5 | Dependency audit: S3 client had advisories. | Medium | **Fixed** by upgrading. Remaining: dev-only `drizzle-kit → esbuild` moderate finding (dev server request issue; not in the production image). |
| S6 | **Open dev mode of the engine** is still the default when no secret is set. | High if misconfigured | Mitigated by production validation; **must set `VOICE_ENGINE_AUTH_SECRET` and `VOICE_ENGINE_REQUIRE_AUTH=true`, and never expose :4100 publicly.** |
| S7 | Rate limits and the realtime hub are **in-memory per instance**. | Medium at >1 instance | Open (risks #41). Needs Redis/pub-sub before scaling out; limits are bypassed by round-robin across instances. |
| S8 | No 2FA, no CAPTCHA, no breached-password check. | Medium | Open (identity.md). |
| S9 | Engine stores unsaved recordings 60 min and saved ones until deleted; **no per-user quota** → disk-fill abuse. | Medium | Open. |
| S10 | SMTP and S3 drivers are not verified against real providers (local sink / mock only). | Medium | Open: needs a staging check. |
| S11 | `docs`/code claims no E2EE; messages and voice are encrypted in transit (HTTPS) and at rest only if the host disk/bucket is. | Info | Documented; do not market as private/E2E. |

## Verified controls
| Area | Evidence |
|---|---|
| AuthN: hashed passwords, login throttle + lockout, session revoke on suspend/password change | `auth.test.ts`, `safety.test.ts` |
| AuthZ: **all 104 auth-required routes return 401 signed out** (permanent sweep) | `route-auth.test.ts` |
| Staff routes 404 for non-staff; check before validation | `safety.test.ts` |
| CSRF: unsafe methods need an allowed `Origin`; cookie without Origin refused | `app.test.ts`/`auth.test.ts` |
| WebSocket requires session + Origin; suspension closes it (4003) | `safety-realtime.test.ts` |
| Input validation: zod on every route, strict objects | route tests |
| Uploads: type sniffing, size caps, server-side re-encode of audio/image/video; storage keys validated | `express.test.ts`, `storage-s3.test.ts`, media tests |
| Private media: served only via API with per-request access rule | `authorization.test.ts`, `express.test.ts` |
| Headers: helmet on API, CSP on web | e2e |
| Secrets: none committed; `.env.example` maintained; production env validation | env tests |

## Not covered
Real iOS/Android/Safari; load/DoS testing; TURN/WebRTC exposure review; SSRF review of any outbound fetch beyond the engine URL (config-only); secret rotation procedures; cloud IAM; backups encryption.
