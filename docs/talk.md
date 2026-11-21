# TALK — private messaging, groups and live voice

Everything on this page was built and tested in Prompt 5. Where something was **not** built or **not** verified, it says so.

## What exists

| Capability | Status |
|---|---|
| 1:1 text and voice messages (natural, and musical from the Voice studio) | **Working**, tested |
| Group chats (≤ 10 people), roles, invitations, group voice messages | **Working**, tested |
| Read status, mute, archive, clear, delete (for me / for everyone) | **Working**, tested |
| Block and report (with evidence snapshots) | **Working**, tested; no moderator console |
| Live 1:1 voice calls (WebRTC/Opus) | **Working** between two separate browsers on one machine (see [results](#what-was-actually-tested)); **not** verified across the internet or through TURN |
| Missed-call records and call history | **Working**, tested |
| Network quality indicator, reconnect, mute | **Working**, tested in two real browsers |
| Live **group** calls | **Not built** (evaluation below) |
| Push / email notifications for messages and calls | **Not built** |
| End-to-end encryption | **Not built.** Not claimed. |
| Moderation console, automated abuse detection | **Not built** |
| Multi-device call hand-off, typing indicators, presence | **Not built** (deliberately: no presence/typing) |

## Rules

### Who can message whom
* Starting a conversation needs the recipient's `whoCanMessage` setting to allow you (default: people they follow), or an accepted invitation between you. Blocked, hidden, unfinished and deleted accounts look like "not found".
* Until the other person replies (or an invitation was accepted) you can send **3** messages; deleting does not reset the count. After that the conversation is *established*.
* Calls need an established conversation. 3 unanswered calls to the same person per hour, and 20 calls per hour overall, are the limits.

### Messages
* Text ≤ 2,000 characters, no control/invisible/bidi characters. Voice ≤ 120 s, normalised to mono 24 kHz 64 kbps MP3 with metadata stripped.
* **Uploaded or recorded audio is always labelled "natural".** A message is "musical" only if it was imported from a result kept in the Voice studio (`voice-import`).
* Retries with the same `clientId` return the original message.
* History is paged by `seq` (`before` / `after`, ≤ 50).

### Deletion and retention
| Action | Effect |
|---|---|
| Delete for me | Hidden for me only; stays for others. |
| Delete for everyone (sender, any time) | Body and audio removed at once; a tombstone remains ("You deleted this message"). |
| Delete for everyone (group owner/admin) | Same, shown as "Removed by a group admin". Admins can moderate members' messages; only the owner can remove an admin's. |
| Clear conversation | Hides everything so far for me only. |
| Leave group | I stop receiving; my past messages stay for the others. When nobody is left, the group, its messages and its audio are deleted. |
| Account deletion (after the 30-day grace) | Their voice files are deleted and their messages disappear for the other person; conversations nobody can reach are removed. |
| Reports | A snapshot of the reported text, or a **copy** of the reported voice message, is kept for 90 days (audio) and 365 days (the report row). This is the one case where a deleted message's content survives, and only for moderation. |

The maintenance script (`pnpm --filter @veya/api purge`) applies the retention rules. Run it daily.

### Groups
Max 10 people (active + invited). The owner and admins add, rename and remove; admins cannot remove other admins or the owner; only the owner promotes or demotes. People must **accept** an invitation, and their `whoCanInvite` is enforced. Creation is all-or-nothing and refusals use one generic message so nobody learns who blocked whom. New members see only messages sent after they join. Ownership passes automatically when the owner leaves. No system messages ("X joined") are written.
**Blocking and groups:** blocking someone hides your direct conversation but does *not* remove either of you from a group you share. You can leave the group.

### Calls
`ringing → active → ended`. Ring 45 s. Reasons: completed, declined, cancelled, missed, busy, failed, network. A busy callee gets "They're on another call" and a *busy* record (shown to them as a missed call). Duration is measured from the moment media connected. See [ADR 0013](adr/0013-talk-messaging-and-live-calls.md) for the state machine, grace periods and reconnection.

## Security
* **Participant-only access.** Every conversation, message, audio and call route checks active membership server-side; anything else returns 404 (tested with a third user for each route). Audio is never at a guessable or static URL, and is `private, no-store`.
* **Realtime socket:** session cookie + `Origin` must match `WEB_ORIGIN` + verified email; 32 KB frame limit; 300 frames/10 s; ≤ 5 connections per user; ping every 25 s, dropped after 60 s of silence. Signaling is relayed only between the two participants of a live call.
* **Encryption:** TLS in transit (deployment must terminate TLS). Stored messages and audio are **not** application-level encrypted. **VEYA does not provide end-to-end encryption for messages**, and the app says so. Call media is DTLS-SRTP.
* **Who sees what:** messages and audio — the participants, and VEYA operators with database/storage access. Reports — operators. No third party receives message content. Recordings are processed on our own API (ffmpeg); musical processing happens only in the self-hosted Voice engine.
* **Abuse controls:** the first-message cap, call throttles, report caps (20/day), block, report-and-block in one step.
* **Not done:** malware scanning of uploads beyond ffprobe validation, rate-limiting by IP reputation, text moderation, link previews (none are generated).

## Infrastructure, bandwidth and cost

### What runs where
| Piece | Choice | Notes |
|---|---|---|
| Signaling + push | WebSocket in the API process (in-memory hub) | One instance. Scale-out: Postgres `LISTEN/NOTIFY` or Redis behind the same interface. |
| 1:1 media | Peer-to-peer WebRTC | No media server. A TURN relay is needed for the ~10–25 % of calls that cannot connect directly (typical industry range; **not measured for VEYA**). |
| TURN | coturn on a small VPS, or Cloudflare Realtime TURN | Configure `STUN_URLS`, `TURN_URLS`, `TURN_SECRET`. |
| Voice messages | `ObjectStorage` interface; **only local disk is implemented** | Production needs an S3-compatible adapter (R2/S3) — not written yet. |
| Database | PostgreSQL | One row per message; indexes on `(conversation_id, seq desc)`. |

### Measured, not assumed
Inside the real two-browser test the Opus stream received **≈ 10.1 KB per 2.5 s ≈ 32 kbps** each way (host/host UDP, RTT 1 ms, 0 loss). A call therefore moves ≈ 0.24 MB per minute per direction; a **relayed** call costs the relay ≈ 0.5–0.6 MB per call-minute with packet overhead (the 0.6 figure is an estimate).

### Cost scenarios
Assumptions (all mine, adjust them): 20 % of monthly users are active daily; each daily user makes 1 call-minute/day (calls) or 1 group-participant-minute/day; 20 % of calls need TURN; each daily user sends 2 voice messages/day of 20 s at 64 kbps (160 KB each) played 1.3 times; 10 % of daily users are connected at once. Prices: Cloudflare Realtime ($0.05/GB egress, first 1,000 GB/month free, shared by SFU and TURN) and LiveKit Cloud (Build $0 / Ship from $50 with 150k min + 250 GB, overage $0.0005/min and $0.12/GB; Scale from $500 with 1.5M min + 3 TB, $0.0004/min and $0.10/GB) were read from their pricing pages on 2026-11-21; VPS and object-storage prices below are **list prices from memory/search snippets and were not re-verified**.

| Monthly users | Daily users | Concurrent sockets | TURN relayed (1:1) | Voice-message storage added / month | Group calls: participant-min and egress | Cloudflare SFU | LiveKit Cloud |
|---|---|---|---|---|---|---|---|
| 1,000 | 200 | ~20 | 1.2k min · 0.7 GB | 1.9 GB | 6k · 4 GB | $0 | $50 (Ship) |
| 10,000 | 2,000 | ~200 | 12k min · 7 GB | 19 GB | 60k · 43 GB | $0 | $50 |
| 100,000 | 20,000 | ~2,000 | 120k min · 72 GB | 192 GB | 600k · 432 GB | $0 | ≈ $297 |
| 1,000,000 | 200,000 | ~20,000 | 1.2M min · 720 GB | 1.9 TB | 6M · 4.3 TB | ≈ $166 | ≈ $2,430 (Scale) |

Reading it:
* **1:1 calls are nearly free to run.** Even at 1M monthly users, relayed traffic (≈ 720 GB) fits inside Cloudflare TURN's free 1,000 GB; a €4–5/month VPS running coturn covers the first release (its included traffic is in the tens of TB; verify the current plan).
* **Signaling:** 20k concurrent sockets is comfortable for one Node process (tens of KB each); the real constraint is availability, not capacity — which is why the hub needs a fan-out layer before a second instance.
* **Voice-message storage is the cost that grows without limit**, because nothing expires. Cumulative storage after 12 months is ≈ 2.3 TB at 100k users and ≈ 23 TB at 1M; at roughly $0.015–0.023/GB-month that is ≈ $35–55 and ≈ $350–530 per month, plus egress (free on R2, ≈ $0.09/GB on S3 — material at 1M users). Decide a retention policy before launch.
* **Group calls**, if built, are the biggest line item: SFU egress per participant-minute ≈ 0.72 MB for a 4-person call (3 incoming streams at 32 kbps).
* The 10 GB-class numbers above are tiny compared with the database and engineering cost of operating the system; treat this as a floor, not a budget.

### Live group calls (not built): evaluation
| Option | Cost shape | Fit |
|---|---|---|
| **Cloudflare Realtime SFU** | $0.05/GB egress, 1,000 GB free | Cheapest at scale; low-level (you write rooms, permissions, signaling); no self-hosting. |
| **LiveKit Cloud** | $50–$500+/month plans + per-minute overage | Rooms, SDKs, recording, good DX; ≈ 10× Cloudflare at 1M users under these assumptions. |
| **LiveKit self-hosted** | A VPS with a 1 Gbps+ uplink per node; you run TURN and scaling | Cheapest cash at scale, highest operating burden; same SDK as the cloud. |
| Mesh P2P | $0 | Rejected: upload grows with N−1, breaks on mobile data at ~4 people. |

**Recommendation:** when group calls are scheduled, start with LiveKit Cloud (or self-hosted LiveKit on one VPS) behind a `calls` interface that accepts a participant list; authorise rooms from the existing group membership, and issue short-lived join tokens from the API. Re-evaluate Cloudflare's SFU once monthly group minutes exceed ≈ 1M. This is a recommendation, not a tested integration.

## What was actually tested

### Automated (`pnpm --filter @veya/api test`, real PostgreSQL)
* **talk.test.ts (30):** permission to start, one-per-pair, blocking either way, ordering/paging/idempotent retries, validation, the first-message cap (including deleted messages), outsiders get 404 on every route, mutual read receipts, mute/archive/clear, inbox pagination, delete for me/everyone/admin, voice upload and Range, voice limits and bad audio, "musical" only via studio import (a forged `voiceKind` is ignored), invitation acceptance opening an established conversation, group acceptance/roles/visibility/size/leave/purge, reports (snapshot, evidence copy, dedupe, caps), account purge.
* **calls.test.ts (21, real WebSocket clients against a listening server):** socket rejects anonymous, unverified and wrong-origin connections; live delivery only to the other participant; pings; malformed and oversized frames (close 1009); 5-connection cap; ring → accept → relayed offer/answer/ICE → connected → end with duration; outsiders cannot signal, accept or end; decline/cancel/missed rules; unanswered-call throttle; one live call per person, busy records, two simultaneous opposite calls → exactly one; established/blocked rules and block ending a live call; **hard socket drop → ended as `network` after the grace period; reconnect within grace keeps the call**; ringing call with vanished caller → cancelled; stale calls finished on restart; ICE/TURN credentials (HMAC verified) and refusal of TURN without a secret.
* **Web (68 incl. 15 new):** quality classification, end-of-call wording, reconnect backoff, list helpers, inbox text, CallPanel states.

### Two separate real browsers (`scripts/e2e-calls.cjs`, 28 / 28 checks passed)
Two Chromium contexts with fake microphones, a live API and the production web build:
* messages arrive live in the other browser; read receipt arrives; an outsider's browser cannot open the conversation;
* the callee's browser rings (≈ 90–300 ms), both reach *connected* (≈ 260–600 ms including mic start);
* **audio really flows both ways** (inbound `bytesReceived` and `totalAudioEnergy` grow at both ends; ≈ 10 KB / 2.5 s each way; path host/host UDP, RTT 1 ms, 0 loss), the remote stream is attached to a playing `<audio>`;
* mute makes the other side's received audio energy drop to exactly 0, unmute restores it;
* killing the **signaling socket** mid-call: media kept flowing (+6 KB in 1.5 s) and the browser re-opened the socket by itself;
* a **UDP media blackout** (iptables drop, ~9 s) was shown as "Reconnecting…" after ≈ 6 s, and after the network returned the call recovered by itself in ≈ 2.5 s with audio flowing again;
* hang-up, decline, cancel-while-ringing (recorded as *missed* for the callee), reload mid-call (the other side is told at once), a browser that vanishes (the other side is told after the 8 s grace used in the test; default 30 s);
* microphone denial, as caller and as callee: clear message, no call created for the caller, the caller is told the call was declined for the callee.

The run found and fixed one real bug: the **Call** button stayed disabled for the first sender after the other person's first reply, because the screen was never told the conversation had become established.

### Limits of that evidence (read this)
* **Both browsers ran on one machine over loopback/host candidates.** That proves signaling, negotiation, Opus transport, mute, ICE restart and the UI. It does **not** prove NAT traversal, TURN, mobile networks or cross-region latency.
* **No latency/jitter shaping:** `tc` is not available in the test environment, so quality under 200 ms+ delay or 10 % random loss was **not** measured. The only network fault injected was a total UDP blackout. The quality indicator's thresholds (RTT > 200 / 400 ms, loss > 3 / 10 %, jitter > 30 / 80 ms) are reasoned defaults, unvalidated on real networks.
* **Permission denial was simulated** by rejecting `getUserMedia` with `NotAllowedError` (headless Chromium cannot show a permission prompt; without the simulation it reports `NotSupportedError`). The UI path is real; the browser's own prompt was not exercised.
* The test microphone is a synthetic 440 Hz tone, so *audio quality* (echo, noise handling, intelligibility) was not judged by anyone. Audio energy values are small because the tone is quiet.
* Chromium only. Safari/iOS and Firefox are untested (Safari needs a user gesture for audio playback and has its own WebRTC quirks).
* The WebSocket hub, call timers and rate limits are in-memory: one API instance only.

## Manual configuration
| Setting | Why |
|---|---|
| `STUN_URLS`, `TURN_URLS`, `TURN_SECRET`, `TURN_TTL_SECONDS` | Without them calls only work on one network. Run coturn with `use-auth-secret` and the same secret; open UDP 3478 and a relay port range, plus TCP/TLS 443 for restrictive networks. |
| `CALL_PEER_GRACE_SECONDS` (default 30) | How long a call survives a vanished connection. |
| `WEB_ORIGIN` | The socket refuses other origins. |
| TLS termination and a reverse proxy that forwards WebSocket upgrades | Browsers require HTTPS for microphone access (except localhost). |
| Daily `purge` job | Retention of reports/evidence and orphan conversations. |
| `VOICE_ENGINE_URL` | Needed for "send a musical message"; the API reports the studio as unavailable (503) when unset. |
