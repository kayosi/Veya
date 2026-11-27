# Launch readiness report — Prompt 10

**Verdict: not ready for public launch. Ready for a closed, staffed pilot after the blockers marked *pilot* are closed.** Nothing was deployed. Evidence for each statement is in the linked docs; where there is none, it is called out.

## Verification run (this release)
`pnpm check` (biome + tsc + tests + builds): shared 10, design-tokens 59, web 122, API **435** tests passing (integration tests run against a real PostgreSQL), voice engine 47 pytest passing, browser e2e `scripts/e2e-safety.cjs` **17/17**. Earlier e2e scripts (express, discover, engagement, communities, calls) were **not re-run** in this session after the Prompt 10 changes (their API tests are in the 435).

## 1. Functional audit (code + tests + scripted browser checks; no real users, no real devices)
| Area | Status | Evidence / gaps |
|---|---|---|
| IDENTITY: register, login, verify email, onboarding, profiles, sessions, deletion | Implemented, tested | auth/profile tests, route-auth sweep. Gaps: SMTP unverified vs real provider; no 2FA/CAPTCHA; no data export |
| MEET: discovery, interest and language filters, invitations, privacy controls | Implemented, tested | meet/discover tests, e2e-discover. Gap: low pool = empty-room risk (product, not code) |
| TALK: DMs, voice messages, groups (≤10), calls | Messages/voice/groups implemented and tested. **Calls: signalling tested with real WebSockets; media only in headless Chromium on one host** | TURN/NAT, reconnection on real networks, group call quality **unverified** |
| EXPRESS: natural voice, musical voice, text, video, replies | Implemented, tested | Intelligibility judged by engine eval scripts, never by listeners; speech latency unmeasured |
| SOCIAL: follow, reactions, comments/replies, feeds, search, communities, notifications | Implemented, tested | Push **unverified** (off without keys); search slow for very common words (P1) |
| **TRUST & SAFETY** (new) | Implemented, tested, browser-verified | mute, report (voice-aware reasons), staff queue/decisions, restrictions, suspension, appeals (four-eyes), account standing. Gaps in trust-and-safety.md |

## 2. Critical bugs and vulnerabilities found and fixed
1. **Voice engine exposed every recording to any caller** (S1) — fixed with owner tokens end to end, tested.
2. **No CSP on the web app** (S2) — fixed, verified in a real browser on the pages exercised.
3. Report handling had no outcome/audit path; removed posts visible to authors; dependency advisory in the S3 client — fixed.
4. Test-found issues during development: staff routes validated bodies before authorizing (leaked shape) — fixed.
No other verified critical bug remains open to my knowledge; that is not proof of absence.

## 3. Security findings still open
S6 engine open-dev default (config blocker), S7 in-memory rate limit/realtime, S8 no 2FA/CAPTCHA, S9 engine quotas, S10 SMTP/S3 unverified, dev-only esbuild advisory. Full table: security-review.md.

## 4. Performance findings
Feeds 34–76 ms p50 and search for normal words ~10 ms at 200k posts (local machine). **Search for a word in every post ~1.1 s (P1).** Engine 0.4 s (6 s clip) / 1.3–1.7 s (30 s clip) on synthetic tones. No load test, no device or network testing. See performance.md.

## 5. Operating cost estimates (assumptions, not measurements)
≈ $20–60 / month at 100 users; $75–220 at 1,000; $300–850 at 10,000; $1,500–4,000 at 100,000 — **infrastructure only; moderation labour, legal and support excluded and likely larger.** See cost-model.md.

## 6. Compliance
Not verified compliant with anything. Data map, regime checklist and document list are in privacy-compliance.md; a lawyer must review.

## 7. Launch blockers (public launch)
B1 legal documents + review · B2 child-safety/CSAM procedure and staffed moderation SLA · B3 engine secret/private network · B4 real SMTP · B5 real object storage · B6 backups + restore drill · B7 monitoring/error tracking · B8 scheduled jobs · B9 data export · B10 real-network call and real-device tests · B11 Redis if multi-instance · B12 load test. *Pilot* minimum: B1 (drafts reviewed), B2, B3, B4, B5, B6, B8 and a moderator on call.

## 8. Incomplete features
Data export; proactive moderation; staff tooling beyond the minimal console; cohort retention and funnels; notification href for moderation points to `/settings/standing` (now exists); restoring removed messages; per-user engine quotas; 2FA; Redis-backed limits; CI/CD and Docker images; real-user validation.

## 9. Recommended next steps
1. Legal review + publish policies. 2. Stand up staging with real SMTP, S3-compatible storage, TURN, secrets; run the e2e scripts there. 3. Write the child-safety runbook and recruit/rota moderators. 4. Real-device and real-network test of recording, playback and calls. 5. Run the user-testing plan with 20 people, then a 100-person pilot, using `pnpm metrics`. 6. Fix P1 and add engine quotas before 10k users. 7. Build data export and CI.

## Manual configuration required
`pnpm --filter @veya/api db:migrate` (migration 0009); `VOICE_ENGINE_AUTH_SECRET` (same value on API and engine) and `VOICE_ENGINE_REQUIRE_AUTH=true`; `pnpm --filter @veya/api staff grant <username> moderator|admin`; schedule `purge`; rebuild web after any `NEXT_PUBLIC_*` change.
