# Real-user validation plan

**No real-user testing has been done.** Everything below is a plan, not a result. Prior "usability" confidence comes only from automated and scripted browser checks at 390 px.

## Method
Moderated sessions of 45 min with 5–8 people per segment × 3 segments (≈20 people): (1) English-speaking friendship seekers, (2) non-native English learners / language exchange, (3) creative users (music/voice). Include low-end Android on mobile data and one iOS Safari device. Then a 2-week invited pilot of 100–200 people with the metrics in analytics.md.
Rules: informed consent; participants' voice recordings are test data, deleted after analysis; compensation; no leading questions; think-aloud.

## Hypotheses and how to test
| # | Question | Task / observation | Success signal (initial thresholds, adjust after pilot) |
|---|---|---|---|
| 1 | Do people understand what VEYA is? | 5-second landing test, then "what is this for?" | ≥ 7/8 describe "meet people and talk by voice" |
| 2 | Can they discover interesting people? | "Find someone you'd like to talk to" | Finds & opens a profile in < 2 min; says why |
| 3 | Do they feel comfortable initiating? | Send an invitation; note hesitation; post-task discomfort rating 1–5 | ≥ 60% send without prompting; median comfort ≥ 4 |
| 4 | Natural voice conversations | Call/voice-message exchange with a stranger-partner | Completes ≥ 3 turns; reports "felt natural" |
| 5 | Create and send voice messages | Record, preview, send, on mobile data | ≥ 90% success unaided; time < 60 s |
| 6 | Enjoy musical expression | Try melodic/rhythmic/harmonized | ≥ 50% would send one to a friend; **intelligibility rated ≥ 4/5** (kill-switch metric) |
| 7 | Return to continue conversations | Day-2 / day-7 follow-up | ≥ 30% return D7 in pilot (hypothesis, unvalidated) |
| 8 | Invite others | Offer invite link at end | ≥ 25% invite at least one person |

## Abandonment risks to watch (most likely first — hypotheses)
1. **Empty room problem:** nobody to talk to → no replies. Mitigation to test: seeded hosts/events, invitation nudges.
2. **Fear of voice / being heard:** reluctance to record. Test: text-first start, voice intros.
3. **Mic permission denial or failure** on real devices; permission-prompt timing.
4. **Unanswered invitations** (low acceptance rate) leading to churn after the first send.
5. **Musical effect sounds gimmicky or unclear** → trust lost; keep natural default.
6. **Safety concerns**: harassment/unsolicited contact; test block/mute/report discoverability.
7. **Data cost / slow media** on mobile networks.
8. Verification email never arrives (SMTP unverified).

Instrument: `product.invitations.acceptanceRate`, funnel (to build), completion rate, D1/D7, reports per 1,000 DAU, and a 3-question exit survey. Decide go/no-go on the pilot, not on this document.
