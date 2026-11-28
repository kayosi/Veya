# Technical and product risks

Ordered roughly by impact. "Mitigation" is what the plan is, not what exists.

| # | Risk | Why it matters | Mitigation |
| --- | --- | --- | --- |
| 1 | **Musical voice quality** *(prototype built; measured, not human-validated — see docs/voice-engine/technical-assessment.md)* — preserving intelligibility, accent and identity while making speech melodic is an unsolved-in-general problem; naive pitch shifting sounds robotic or garbles words. | It is the core differentiator. | Prototype *before* building product around it; define measurable intelligibility (e.g. ASR word-error-rate delta, listening tests); keep natural speech the default and the original always available. |
| 2 | **Compute cost of audio processing** *(measured: ~0.07× real time on 2 vCPU, no GPU; no cloud price verified)* at scale (ML or heavy DSP per message). | Threatens "affordable to operate". | Async jobs, per-user quotas, short max duration, cost per minute measured in the prototype, cache renditions. |
| 3 | **Voice data is personal (often biometric) data.** | GDPR/CCPA/BIPA-style exposure; trust. | Retention + deletion design per table; no third-party audio processors without consent and documentation; no cloning; no E2EE claims; legal review before launch. |
| 4 | **Real-time voice reliability** — NAT traversal, mobile networks, echo, device quirks. | Calls that fail feel broken. | TURN from day one (budget bandwidth), Opus tuning, ICE restart, SFU for groups, real-device testing matrix. |
| 5 | **Cold start** — a people-discovery network is empty at launch. | Discovery with no people has no value. | Launch in focused interest/language communities; support starting a conversation without posting. |
| 6 | **Safety & abuse** — strangers + voice = harassment, grooming, spam. Voice is hard to moderate. | Legal liability, minors' safety, brand. | Block/report in the first messaging milestone (not later); rate limits on first-contact; consider age gating; moderation tooling and policy before public launch; evaluate audio moderation vendors. |
| 7 | **Self-hosted auth** (ADR 0011): no 2FA, CAPTCHA or breach-password check; SMTP and legal text unverified. | We own the abuse and account-takeover surface. | Tested basics; add 2FA, CAPTCHA, HIBP and a real mail provider before public launch; legal review of terms/age gate. |
| 8 | **Rate limiter is in-memory** and per-instance. | Ineffective behind multiple instances. | Move to shared store (Redis/Postgres) when scaling beyond one instance (ADR 0008). |
| 9 | **Brand colour contrast** — specified pairings fail WCAG AA. | Accessibility and legal exposure. | Derived shades + tests (done); needs owner sign-off (see DESIGN_SYSTEM.md §2). |
| 10 | **Browser audio recording differences** (Safari vs. Chrome codecs, background tab throttling, permissions). | Failed/garbled recordings. | Feature-detect MediaRecorder formats, normalise server-side with FFmpeg, test on real iOS/Android devices. |
| 11 | **Global/low-bandwidth reach** — heavy pages and large media exclude users. | Core product requirement. | Small JS budget, compressed audio renditions, resumable uploads, offline-tolerant UI states. |
| 12 | **Toolchain bleeding edge** — Next 16, React 19, TypeScript 7, Vitest 5, Zod 4, Biome 2 pinned exactly. | Ecosystem gaps, churn. | Exact version pins and lockfile; revisit on upgrades. |
| 13 | **Modular monolith erosion** — modules reaching into each other's tables. | Defeats the reason for the pattern. | Service-interface rule (architecture.md); add an import-boundary lint rule. **Known exception:** Meet reads identity tables in SQL and identity calls two meet helpers (ADR 0012). |
| 15 | **Discovery cost grows linearly** with eligible people (≈280 ms p50 at 10k, measured). | Slow feed and DB load at scale. | Candidate pre-filter / materialised scores before ~50k people (ADR 0012). |
| 16 | **Invitation abuse via many accounts.** | Caps are per account. | Verified email, route limits, decline pause; add CAPTCHA/phone or device signals and reporting before public launch. |
| 17 | **Calls beyond one machine are unverified.** TURN, NAT traversal, mobile networks, Safari/Firefox and latency/loss quality were not tested (docs/talk.md). | A call that works on localhost can still fail for real users. | Deploy coturn, test on real devices/networks before launch; validate the quality thresholds. |
| 18 | **Single-instance realtime** — in-memory hub, call timers and rate limits. | A second API instance would miss events and double-run timers. | Postgres LISTEN/NOTIFY or Redis fan-out and a shared timer owner before scaling out (ADR 0013). |
| 19 | **No E2EE; messages and voice stored readable by operators.** | Privacy expectations for private conversations. | Say so in the UI (done); access controls and retention (done); consider E2EE only as a separate, tested project. |
| 20 | **Unbounded voice-message storage** and no moderation console. | Cost grows forever; reports pile up unread. |
| 21 | **In-process video transcoding.** CPU competes with the API; jobs are lost on restart and not shared across instances. | Slow API under upload bursts; failed "interrupted" videos. | Bounded queue (503 when full), restart recovery, 24 h sweep. Move to a worker with a durable queue before scale. |
| 22 | **S3 adapter never run against a real bucket**; whole-object reads (≤ ~20 MB) and 60 MB uploads through the API. | Misconfigured production storage; memory and bandwidth pressure. | Stub-server tests; manual verification checklist in docs/express.md; presigned direct upload + streaming is the upgrade. |
| 23 | **Public media caching vs deletion.** Browsers may keep public media up to 5 minutes after delete; a shared CDN would cache longer. | Deleted content still served. | `private, max-age=300` only; do not put a shared cache in front without signed URLs and purge. |
| 24 | **Engine `savedId` is a bearer secret**; the engine has no accounts. | Someone holding an id could publish another person's kept result. | 128-bit random ids; the engine must gain auth and ownership before it leaves localhost. |
| 25 | **No captions/transcripts, no reply notifications, no ranking or discovery of posts.** | Accessibility gap; weak repeat usage; global chronological feed will not scale socially. | Roadmap; transcripts need a speech-to-text provider decision (privacy). | Decide retention before launch; S3/R2 adapter; build a minimal moderation view (docs/talk.md). |
| 14 | **Scope creep into "a collection of features".** | Product discipline rule. | Each feature must map to MEET, TALK or EXPRESS; roadmap order in architecture.md. |

## Voice-engine risks (added with the prototype)

| # | Risk | Why it matters | Mitigation / status |
| --- | --- | --- | --- |
| V1 | **No human validation**: identity, naturalness, emotion, accent preservation are unmeasured. | The product's differentiator may not be perceived as good. | Listening protocol + pack generator provided; run before building on it. |
| V2 | **Tonal languages**: snapping pitch to a scale can alter lexical tone and meaning. | Could make words unintelligible for Mandarin/Yoruba/Vietnamese etc. speakers. | Untested with real speakers; test or disable Melodic for tonal languages. |
| V3 | **Melodic effect is subtle at the default** (output pitch only ~4 cents closer to the scale at 0.5; clear only near max). | May not read as "musical". | Decide from listening data; tune default/caps then. |
| V4 | **Harmonized hurt clarity** in the first version (a real word was lost); mitigated, one clip only. | Intelligibility is a hard requirement. | Pad opt-in, quieter backing, less reverb; re-test with people. |
| V5 | **Engine has no authentication, ownership checks or encrypted storage.** | Voice is personal data. | Localhost-only by default; production needs the controls listed in docs/voice-engine/privacy.md. |
| V6 | **Real-device playback untested** (iOS Safari, low-end Android). | Silent failures on the main target devices. | MP3 + AAC with range requests/faststart verified by tooling only; run a device matrix. |
| V7 | **Licensing**: GPL tools (Parselmouth, Pedalboard, Rubber Band) deliberately avoided in the shipped engine; FFmpeg build/codec patents unchecked. | Copyleft/store-distribution constraints. | docs/voice-engine/research.md; verify FFmpeg licence/patents before distribution. |

## Social graph and engagement (Prompt 7)

| # | Risk | Impact | Mitigation / status |
|---|---|---|---|
| 26 | **Link filter is a heuristic.** | Obfuscated links pass; spam is not solved. | Reports, blocks, per-thread and hourly caps. A reputation system is the next step. |
| 27 | **Limits are per account and in memory.** | Many accounts can still flood; limits reset on restart. | ADR 0008; device/IP reputation and shared store are future work. |
| 28 | **Counts computed per request.** | Hot posts get slower reads. | Indexed; add a counter cache when measured. |
| 29 | **No notifications for engagement.** | Authors miss replies and invitations from posts. | Planned with notifications. |
| 30 | **Style reuse relies on the engine's bearer `savedId`.** | The API cannot prove the author owns the saved result. | Same limitation as ADR 0014 item 5; engine auth is on the V5 list. |

## Feed and discovery (Prompt 8)

| # | Risk | Impact | Mitigation / status |
|---|---|---|---|
| 31 | **Ranking is unvalidated with real users.** | Weights may not produce meaningful interaction. | Explainable weights in one file; tune with real data. |
| 32 | **Bounded candidate pool and per-instance caches.** | Repeats on quiet networks; inconsistent across instances. | Documented; shared cache and larger pool when measured. |
| 33 | **Topic/hashtag spam and gaming.** | Trending can be manipulated by a few accounts. | ≥2 distinct authors required; reports and blocks; reputation is future work. |
| 34 | **Analytics are counts and can be bypassed or under-counted** (opt-out, GPC, blockers). | Insights understate real activity. | Stated in the UI; privacy preferred over precision. |
| 35 | ~~Communities absent.~~ Built in Prompt 9 (see 36–41). | — | — |
| 36 | **Push is unverified against real push services.** | Notifications may never reach devices; endpoints, JWT or browser quirks may differ. | OFF without keys and UI hides it; payload-free; in-app centre is the source of truth; test with real FCM/Mozilla/Apple before enabling. |
| 37 | **Community moderation depends on volunteers and has no report queue for moderators.** | Abuse inside a community may wait for platform review. | Moderator tools and log exist; reports go to the platform; add a moderator queue and a staff console. |
| 38 | **Private community existence and member lists are visible** (card to anyone with the address; members see members). | Minor privacy leak. | Documented; consider unlisted slugs/invite-only mode. |
| 39 | **Retention measures are unvalidated.** | We may optimise the wrong signal. | Aggregate definitions in place; validate with real users before acting; no manipulative loops by policy. |
| 40 | **Notification fan-out is synchronous and in-process** (discussions capped at 200 subscribers). | Large communities could slow posting. | Caps; move to the job queue before raising limits. |
| 41 | **Realtime events are per instance (in-memory hub).** | Bell updates only reach people connected to the same instance. | Focus refresh covers it; needs pub/sub when scaling out. |
| 42 | **Voice engine open dev mode** (no secret = no auth). | Every recording readable by anything that reaches the port. | Fixed for configured deployments (ADR 0018); production validation + `VOICE_ENGINE_REQUIRE_AUTH`; never expose the port. |
| 43 | **No proactive moderation or child-safety procedure.** | Illegal/abusive content survives until reported; legal exposure. | Documented in trust-and-safety.md; blocker B2. |
| 44 | **Full-text search slows with words present in most posts** (~1.1 s at 200k posts). | Search latency/DB load at scale. | Rate-limited; fix options in performance.md; before 10k users. |
| 45 | **Moderation is staffed by humans nobody has hired yet.** | Urgent reports (threats, self-harm, underage) wait. | Staff console + priority queue exist; needs a rota and SLA. |
| 46 | **No user data export.** | Access/portability obligations unmet. | Blocker B9. |
| 47 | **Engine has no per-user storage quota.** | Disk-fill abuse. | Open. |
| 48 | **Render free + `onrender.com` domains break sign-in** (cross-site cookies) and free plans block SMTP 25/465/587, sleep, and have no TURN. | Pilot unusable or calls unreliable. | Own domain with `app.`/`api.`/`voice.` subdomains; SMTP on another port; see docs/deploy/render-neon.md. |

## Known limitations of this foundation

- Authentication exists (ADR 0011) but see docs/identity.md for its limitations.
- No Dockerfile, CI pipeline, or deployed environment.
- Single-instance assumptions (rate limiting). No metrics/tracing yet (logs only).
- CSP: helmet on the API; the web app sets a nonce CSP in `proxy.ts` (verified in Chromium for the pages in `e2e-safety.cjs`; other browsers/pages unverified).
- Web tests are unit-level; browser e2e scripts live in `scripts/e2e-*.cjs` and run by hand against a live stack (not in CI; no CI exists).
- Fonts cover Latin/Cyrillic/Greek only.
