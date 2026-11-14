# Technical and product risks

Ordered roughly by impact. "Mitigation" is what the plan is, not what exists.

| # | Risk | Why it matters | Mitigation |
| --- | --- | --- | --- |
| 1 | **Musical voice quality** — preserving intelligibility, accent and identity while making speech melodic is an unsolved-in-general problem; naive pitch shifting sounds robotic or garbles words. | It is the core differentiator. | Prototype *before* building product around it; define measurable intelligibility (e.g. ASR word-error-rate delta, listening tests); keep natural speech the default and the original always available. |
| 2 | **Compute cost of audio processing** at scale (ML or heavy DSP per message). | Threatens "affordable to operate". | Async jobs, per-user quotas, short max duration, cost per minute measured in the prototype, cache renditions. |
| 3 | **Voice data is personal (often biometric) data.** | GDPR/CCPA/BIPA-style exposure; trust. | Retention + deletion design per table; no third-party audio processors without consent and documentation; no cloning; no E2EE claims; legal review before launch. |
| 4 | **Real-time voice reliability** — NAT traversal, mobile networks, echo, device quirks. | Calls that fail feel broken. | TURN from day one (budget bandwidth), Opus tuning, ICE restart, SFU for groups, real-device testing matrix. |
| 5 | **Cold start** — a people-discovery network is empty at launch. | Discovery with no people has no value. | Launch in focused interest/language communities; support starting a conversation without posting. |
| 6 | **Safety & abuse** — strangers + voice = harassment, grooming, spam. Voice is hard to moderate. | Legal liability, minors' safety, brand. | Block/report in the first messaging milestone (not later); rate limits on first-contact; consider age gating; moderation tooling and policy before public launch; evaluate audio moderation vendors. |
| 7 | **Authentication choice is open** (own credentials vs. managed provider; email/phone/OAuth). | Security-critical, hard to change; phone/SMS has cost and abuse issues globally. | Decide in ADR before the accounts milestone; strongly consider a vetted library/provider over hand-rolled auth. |
| 8 | **Rate limiter is in-memory** and per-instance. | Ineffective behind multiple instances. | Move to shared store (Redis/Postgres) when scaling beyond one instance (ADR 0008). |
| 9 | **Brand colour contrast** — specified pairings fail WCAG AA. | Accessibility and legal exposure. | Derived shades + tests (done); needs owner sign-off (see design-system.md §2). |
| 10 | **Browser audio recording differences** (Safari vs. Chrome codecs, background tab throttling, permissions). | Failed/garbled recordings. | Feature-detect MediaRecorder formats, normalise server-side with FFmpeg, test on real iOS/Android devices. |
| 11 | **Global/low-bandwidth reach** — heavy pages and large media exclude users. | Core product requirement. | Small JS budget, compressed audio renditions, resumable uploads, offline-tolerant UI states. |
| 12 | **Toolchain bleeding edge** — Next 16, React 19, TypeScript 7, Vitest 5, Zod 4, Biome 2 pinned exactly. | Ecosystem gaps, churn. | Exact version pins and lockfile; revisit on upgrades. |
| 13 | **Modular monolith erosion** — modules reaching into each other's tables. | Defeats the reason for the pattern. | Service-interface rule (architecture.md); add an import-boundary lint rule when the second module lands. |
| 14 | **Scope creep into "a collection of features".** | Product discipline rule. | Each feature must map to MEET, TALK or EXPRESS; roadmap order in architecture.md. |

## Known limitations of this foundation

- No authentication, so no endpoint can be protected yet and **none expose user data**.
- `users`/`profiles` are schema-only: no API routes create or read them.
- No Dockerfile, CI pipeline, or deployed environment.
- Single-instance assumptions (rate limiting). No metrics/tracing yet (logs only).
- CSP is set by helmet on the API; the **web app has no Content-Security-Policy yet** (needs nonce handling for the theme script).
- Web test coverage is unit-level; there are no browser end-to-end tests yet.
- Fonts cover Latin/Cyrillic/Greek only.
