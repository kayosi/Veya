# Trust & safety

What exists, who can do what, and what does **not** exist yet. Verified by `apps/api/test/safety*.test.ts`, `route-auth.test.ts`, `scripts/e2e-safety.cjs`.

## Tools for people
| Tool | Effect | Notes |
|---|---|---|
| Block | Both disappear from each other; follows removed; no notice | Existing (Prompt 5+) |
| **Mute** | Hides the person's posts (feeds, replies, discover) and notifications from them; silent | Profile button; list in *Account standing* |
| Report | Person, post, message or conversation, with a reason; voice messages attach a **copy** of the audio as evidence | Reasons include voice_impersonation, non_consensual_recording, self_harm, underage |
| Conversation controls | Delete for me/everyone, clear, leave group, group admin removal | See talk.md |
| Account standing | Shows each decision in plain words, restriction end, appeal status | `/settings/standing` |
| Appeal | One per decision, within 30 days, ≥10 characters; reviewed by a *different* moderator | Suspended people use `/appeal` with credentials |

## Staff
Roles: `moderator`, `admin`. Granted by CLI only. Console at `/staff` (queue ordered urgent → high → normal then oldest; report detail with snapshot, evidence audio,
prior actions; decisions: dismiss, warn, remove content, restrict (scope + days), suspend). Moderators must give a suspension end date; only admins can suspend indefinitely.
Opening a report and playing evidence audio are logged (staff id, report id).

Priority: urgent = underage, violence_or_threats, self_harm, non_consensual_recording · high = impersonation, voice_impersonation, sexual_content.

## Voice-specific abuse
* **Harassment by voice message:** report attaches the audio copy (retained 90 days); restriction `messaging` or suspension available; mute/block for the target.
* **Impersonation / voice impersonation:** high priority. VEYA has no voice cloning, and the musical engine keeps the speaker's own voice.
* **Non-consensual recording:** urgent; staff can remove a post (`remove_content`); a recording of someone in a *private message* can be reported by the recipient only.
* **Self-harm:** urgent queue item. There is **no automated crisis outreach**; a human must read it.

## Not built (be honest)
* No automated content scanning (no hash-matching, no speech/abuse classifiers). Everything depends on reports. **Launch blocker for any market with proactive-duty rules** (see privacy-compliance.md).
* No staff-initiated action without a report; no user-visible report status ("we've acted") beyond a notification.
* Removed *messages* cannot be restored; staff tooling has no search, bulk action, shift/assignment or SLA timers.
* No 24/7 coverage assumption. Child-safety escalation (e.g. NCMEC/IWF reporting) has **no procedure** yet — needs a legal-reviewed runbook before launch.
* Moderation records are deleted on account purge (cascade); retention of records needed for legal defence needs a decision.
