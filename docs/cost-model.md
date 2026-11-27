# Operating cost model

**These are estimates, not measurements.** VEYA has no production traffic. Prices are rounded list-price *ranges* from general knowledge of common providers and **must be re-quoted** before budgeting. "Active user" = monthly active user (MAU).

## Assumptions (change them and recompute)
| Assumption | Value | Basis |
|---|---|---|
| DAU / MAU | 30% | typical social app range; unvalidated |
| Voice messages sent per DAU/day | 3 × 20 s, ~32 kbps MP3 ≈ 80 KB each | engine output format; plays per DAU ≈ 10 |
| Short video | 5% of MAU post ~4/month at ~5 MB transcoded; each DAU watches ~3/day at ~2 MB | guess |
| Stored media per MAU per month | ≈ 3.5 MB (voice 2.2 + video 1.0 + images 0.3), cumulative | derived |
| Egress per DAU/day | ≈ 7 MB (voice 0.8 + video 6) → ≈ 63 MB per MAU/month | derived |
| Voice processing | ≈ 0.5 musical clips/DAU/day × 15 s; CPU ≈ 5 s per 30 s of speech (3× the measured sine timing) | measured ×3 guess |
| Calls | 5% of DAU × 10 min/day; ~20% need TURN relay at ~80 kbps | guess; group calls assumed similar |
| Moderation labour | **excluded** (see below) | |

## Monthly infrastructure estimate (USD)
| Item | 100 MAU | 1,000 | 10,000 | 100,000 |
|---|---|---|---|---|
| API + web compute | 10–20 | 25–50 | 60–150 | 300–700 |
| PostgreSQL (managed) | 0–15 | 25–50 | 100–250 | 400–1,000 (HA) |
| Voice engine compute | shared | 10–25 | 40–100 | 200–450 |
| Object storage (cumulative after 12 mo) | <1 | ~1 | 5–10 (≈0.4 TB) | 60–100 (≈4 TB) |
| Egress (≈0.006 / 0.06 / 0.6 / 6.3 TB) | ~0 | ~0 | 0–40 | 0 (zero-egress storage) to 300–550 (S3+CDN) |
| TURN / realtime | 0–5 | 5–15 | 20–60 | 150–350 |
| Redis / pub-sub (needed ≥2 instances, risk #41) | – | – | 15–40 | 60–150 |
| Email (verification, reminders) | 0 | 0–10 | 20–80 | 200–500 |
| Monitoring, logs, error tracking | 0 | 0–20 | 30–70 | 200–500 |
| Backups | incl. | 5 | 10–30 | 60–150 |
| Authentication | included (self-built) | | | |
| Push (FCM/APNs free; if enabled) | 0 | 0 | 0 | 0 |
| **Total (rounded)** | **≈ 20–60** | **≈ 75–220** | **≈ 300–850** | **≈ 1,500–4,000** |
| Per MAU | – | ≈ 0.08–0.2 | ≈ 0.03–0.09 | ≈ 0.015–0.04 |

## What drives the cost
1. **Video egress** dominates at scale; choose storage with free/cheap egress or a CDN, and cap bitrates (see engine/ffmpeg settings).
2. **Moderation and support people** will exceed infrastructure: even one part-time moderator is typically more than the 1,000-user bill, and 24/7 coverage at 100k users is a team. Not estimated here.
3. Database size is small relative to media (text/metadata) but connection counts and HA matter.
4. Voice processing is cheap per message; peak concurrency, not average, sizes the engine.
5. Legal/compliance (counsel, DPIA, registration fees, insurance) and app-store fees are excluded.

## Estimate vs. actual
Measured in this repo: engine timings (performance.md) and query timings. **Everything else above is assumption.** After the pilot, replace the table with real MAU, DAU, bytes stored/served per user, minutes of calls, and the actual invoice.
