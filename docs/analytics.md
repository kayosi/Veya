# Analytics (aggregate only)

`pnpm --filter @veya/api metrics [days]` prints three blocks of **counts and ratios only** — no identities, no content. Source: `modules/discover/analytics.ts` (events), `notifications/retention.ts`, and (Prompt 10) `discover/product-metrics.ts`. Run against a real database (e2e DB) it produced the figures shape shown in the launch report; values there are from test data, not users.

| Requested metric | Where | Definition |
|---|---|---|
| DAU | `product.activity.dau_yesterday` | Distinct people with an `activity_days` row on the previous UTC day (a day with any authenticated app use) |
| WAU / MAU | `product.activity.wau`, `.mau` | Distinct active days over the last 7 / 30 days; `stickiness` = DAU/MAU |
| Repeat conversations | `retention.repeat_conversations`, `two_way_conversations` | Conversations with messages on ≥2 separate days / replies from both sides |
| Invitations accepted | `product.invitations` | Created in window; `acceptanceRate` = accepted / sent |
| Voice messages | `product.messages.voice_natural/voice_musical` | Non-deleted-or-deleted rows created in the window |
| Musical voice messages | `messages.voice_musical`, `voicePosts.published_musical`, `musicalShareOfVoice` | `voice_kind='musical'` |
| Processing success rate | `product.voicePosts.processingSuccessRate` | Published voice posts ÷ (published + failed). **Covers server-side publish of posts only**; the interactive studio's DSP failures are not recorded (gap) |
| Listening completion | `engagement.completions`, `completionRate` | Completed plays ÷ plays (client events) |
| Voice replies | `engagement.voice_replies` | Replies of kind voice |
| Retention | `engagement.returning_users`, `retention.*` | Returning = active on a day after first activity; cohort curves (D1/D7/D30) are **not computed** (gap) |
| Community activity | `retention.communities`, `active_communities`, `community_discussions/replies`, `new_community_members` | |
| Reports & safety incidents | `product.safety.*` | Counts of reports (urgent/open/actioned/dismissed), median hours to resolve, actions by kind, appeals and overturned, mutes, blocks |

Privacy: events are counters; no content, no voice analysis. Do not add per-person dashboards without updating privacy-compliance.md. Verified by `test/product-metrics.test.ts` (counts correct, no username/id in output, null ratios instead of division by zero). Not built: dashboards, cohort retention, funnel (register → onboarding → first invitation), alerting.
