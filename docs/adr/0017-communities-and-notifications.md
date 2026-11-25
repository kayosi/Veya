# ADR 0017 — Communities, conversation spaces, notifications and retention

Status: accepted (Prompt 9)

## Context
VEYA needs places for sustained conversation among more than two people and a way to tell people that something they care about happened, without turning into an engagement machine, an expensive live-audio product or a push-notification fiction.

## Decisions
1. **Communities and spaces are one table** (`communities`, `kind` = community | space). A *space* is a topic room capped at 100 members, a *community* at 2000. Roles are owner / moderator / member; exactly one active owner (partial unique index). Access is public or private. Private communities show outsiders only a card, are never listed or searched, and joining means asking.
2. **Discussions are posts.** A community discussion is a normal `posts` row with `community_id` and audience `community` (check constraint ties the two). Voice, musical voice, text and replies therefore reuse the whole EXPRESS pipeline. Community posts are excluded from every personal feed, search, discover and repost path and can never be made public by editing. Video is not allowed in communities (cost and moderation load).
3. **No live audio.** "Voice discussions" are asynchronous voice posts and voice replies. A live room would need a media server (SFU), moderation of live speech and per-minute cost, none of which is justified before people use asynchronous spaces. Revisit after real usage data. Group chat stays the Prompt 5 group model, separate from communities.
4. **Moderation is role based and logged.** Moderators approve/deny requests, invite, remove members, ban/unban non-moderators, remove posts, edit description/topics/rules. Only the owner renames, changes access, assigns roles, transfers ownership or acts on moderators. Non-members get 404 on moderator actions, plain members 403. Every action is written to `community_mod_log` (reason notes only; never post content). Owner leaving hands over to the longest-standing moderator, else the oldest member; the last member leaving deletes the community.
5. **Notifications are rows, not events.** One `notifications` table; a partial unique index on `(user_id, dedupe_key)` for unread rows collapses repeats ("Bo and 4 others reacted") with a `count`. `notify()` never throws (a failed notification must not fail the action), honours per-kind preferences, blocks, inactive accounts and self-actions, emits a realtime `notification.new` over the existing WebSocket and only sends push if the person has no live socket. Notification payloads hold ids and small facts, never message or post text.
6. **Push is payload-free Web Push with VAPID** built on `node:crypto`. Because nothing is encrypted-in-payload there are no encryption keys to store; the service worker shows generic text. Push is OFF unless `VAPID_*` is configured (`/v1/push/config` says so, subscribing returns 404). Endpoints are allow-listed to known push services, 5 devices per person, dead subscriptions are removed. It is verified only against a fake push service; **no real FCM/Mozilla/Apple delivery has been tested.**
7. **Retention without manipulation.** Prompts are deterministic and identical for everyone (40 daily, 12 weekly, UTC) so there is no personalised hook. Reminders are opt-in (off by default), only about invitations waiting more than 48 h, at most one per person per week and never twice about the same thing. No streaks, no "you're missing out", no counters that reset. Success is measured by `retentionMetrics` (aggregate only): repeat conversations on ≥2 days, two-way conversations, new mutual follows, connections that then talked, community discussions and replies, and notification read rates, not time spent.

## Consequences
- One moderation vocabulary across communities; community moderators cannot yet see user reports (reports go to the platform).
- Membership is visible to fellow members.
- In-memory hub means realtime notification events are per instance (as ADR 0008/0013).
- Measurement exists but is unvalidated until real people use it.
