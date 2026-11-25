# Communities, conversation spaces, notifications and retention

Built in Prompt 9. Decisions: [ADR 0017](adr/0017-communities-and-notifications.md).

## Status at a glance
| Area | State |
| --- | --- |
| Communities and conversation spaces (create, profile, topics, rules, public/private, join/leave/request/invite, roles, moderation log, ownership transfer) | **Implemented**, API + web, tested |
| Community discussions (text, natural voice, musical voice, replies) | **Implemented** (asynchronous posts) |
| Starter spaces (Philosophy, Music, Culture, Technology, Language exchange, Everyday conversations) | **Implemented** as form presets; nothing is pre-created or fake |
| Group conversations (text, voice, musical voice, invitations, members) | **Implemented in Prompt 5** (`docs/talk.md`); unchanged, separate from communities. Group invitations now notify |
| Live audio rooms | **Not built** (see ADR 0017 §3) |
| In-app notifications, centre, unread count, mark one/all read, preferences, pagination, realtime bell | **Implemented**, tested |
| Push notifications | **Implemented but OFF without VAPID keys; verified only against a fake push service** |
| Daily prompt, weekly musical challenge, reminders, retention metrics | **Implemented** |

## Permissions matrix
| Action | Non-member | Member | Moderator | Owner |
| --- | --- | --- | --- | --- |
| See card of a private community | yes (name, description, topics, count) | yes | yes | yes |
| Read discussions / people / rules of a private community | no | yes | yes | yes |
| Read a public community | yes | yes | yes | yes |
| Join | public: join · private: request | — | — | — |
| Post / reply | no | yes | yes | yes |
| Approve/deny requests, invite | 404 | 403 | yes | yes |
| Remove member; ban/unban (non-moderators) | 404 | 403 | yes | yes |
| Remove a post (reason required) | 404 | 403 | yes | yes |
| Edit description, topics, rules | 404 | 403 | yes | yes |
| Rename, change access | 404 | 403 | 403 | yes |
| Assign roles, act on moderators, transfer ownership | 404 | 403 | 403 | yes |
| Read the moderation log | 403 | 403 | yes | yes |

Limits: 5 topics, 10 rules, 10 owned communities per person, 3 created per day, reserved slugs, space 100 / community 2000 members.

## Notifications
Kinds → preference switch: follow, follow_request (`notify_new_follower`/`notify_follow_request`); reaction (`notify_reactions`); reply, voice_reply (`notify_replies`); mention (`notify_mentions`); message (`notify_messages`); invitation, invitation_accepted, group_invite (`notify_invites`); community_* (`notify_community`); reminder (`notify_reminders`, **off by default**).
- Repeats collapse into one line with a count; the line text never includes message or post content.
- Muted conversations, blocked people, unverified or deleted accounts and your own actions never notify.
- A mention notifies only if the post is visible to the mentioned person.
- Reading a conversation marks its message notification read. Old notifications are purged (read after 90 days, any after 180) by `pnpm --filter @veya/api purge`.
- API: `GET /v1/notifications` (cursor, `unread`), `GET /v1/notifications/unread-count`, `POST /v1/notifications/:id/read` (404 for someone else's), `POST /v1/notifications/read-all`.

## Push — what is and is not true
- Needs `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`. Without them the UI hides the toggle and the API reports `enabled:false`.
- Pushes carry **no payload**: the device only learns that something is waiting. Opening the app shows the real notification.
- Sent only on creation and only if the person has no open realtime connection.
- Tested against a fake push service (JWT shape, allow-list, cleanup of 404/410). **Not tested against real FCM, Mozilla autopush, WNS or APNs, nor on iOS Safari or Android devices.**

## Prompts and retention
- `GET /v1/prompts/today`: today's conversation prompt and this week's musical challenge, same for everyone (UTC, Monday–Sunday). Answers are ordinary posts tagged `#dailytopic` / `#musicalchallenge` (added automatically from the composer). Counts include public posts only.
- Reminders (`pnpm --filter @veya/api reminders`, schedule it daily): only for people who turned them on, only for an invitation (conversation, group or community) pending more than 48 h, at most one per person per 7 days, never twice for the same invitation.
- Not built on purpose: streaks, "X people are waiting", engagement-optimised ranking of notifications, re-engagement pushes.
- Measurement: `pnpm --filter @veya/api metrics` prints `retention` (aggregate only): repeat conversations (both people wrote, on ≥2 days), two-way conversations, new mutual follows, new connections that then talked, active communities, community discussions and replies, new community members, notifications created/read, reminders sent/read, push devices. These are *definitions of success*, not evidence of it: nothing has been measured with real users.

## Tests
- API: `test/community.test.ts` (17: lifecycle, private visibility, role matrix, ban/remove, post removal, ownership transfer, limits, feed isolation), `test/notifications.test.ts` (26: authorization, dedupe, preferences, blocks, mentions, push allow-list/JWT/cleanup with a fake service, reminders limits, retention metrics). Full API suite: 411 passing.
- Web: `components/community/community.test.tsx` (12) and the existing suites: 116 passing.
- Real browsers (390 px, real engine): `scripts/e2e-communities.cjs`, 38/38 checks: create from starter, join, community composer, real musical voice discussion, feed isolation, mention → bell → centre → mark all read, 403/404 matrix, moderator removal with log, private request/approve, daily prompt answer tagging, preference switch-off, push honestly off, layout.

## Known limitations
- Push unverified against real services; payload-free by design (generic text).
- User reports go to the platform only; community moderators have no report queue.
- Fellow members can see the member list; private communities reveal their existence to anyone who has the address (card only).
- Posts of people who leave or are removed remain (moderators can remove them).
- Moderator removal is available from the community feed; replies are removed from the thread by their author or the thread owner, or via the API.
- Approving a follow request does not notify the requester.
- Community chat rooms do not exist; use groups (Prompt 5) for chat.
- No live audio; no video in communities.
- Community-discussion subscribers are capped at 200 per post for notification fan-out.
- Realtime events are per API instance (in-memory hub).
- Retention metrics are unvalidated with real users.

## Manual configuration
1. Apply migration `0008_community`: `pnpm --filter @veya/api db:migrate`.
2. Optional push: `pnpm --filter @veya/api push:keys` → set `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` (a `mailto:` or https URL); serve the web app over HTTPS (service workers need it).
3. Schedule `pnpm --filter @veya/api reminders` (daily) and `pnpm --filter @veya/api purge` (daily).
4. Review `pnpm --filter @veya/api metrics` weekly.
