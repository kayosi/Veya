# Identity, profiles and privacy (Prompt 3)

Decision record: [ADR 0011](adr/0011-authentication-and-identity.md).

## Implemented (tested)
* **Authentication:** register, email verification, login/logout, forgot/reset password, change password, change email (needs password and confirmation by link), session list and revoke, per-route rate limits, login lockout (8 failures/15 min).
* **Onboarding (4 steps, all optional except name and language):** photo and bio; language, interests, "open to"; voice introduction; privacy. Profile stays invisible until onboarding is complete and email verified.
* **Profiles:** avatar (re-encoded to 512 px WebP, EXIF/GPS stripped), display name, unique username (30-day change cooldown), bio, interests, languages, optional country, voice introduction, follower/following counts, share link, follow/unfollow, follow requests for private profiles, block/unblock.
* **Voice introduction:** natural recording or upload (validated and normalised to mono MP3, 1–45 s); a musical version can be imported from the voice prototype as an **optional** choice. Never processed by default; no voice cloning.
* **Preferences:** who can message, who can invite, discovery visibility, profile privacy (public / members / followers), notification choices, location (country only, off by default), blocked list, account deletion.
* **Security:** server-side authorization everywhere, impersonation guards (reserved names, look-alike fold, "veya" blocked, hidden Unicode rejected in names), no enumeration, CSRF check.
* **Tests:** 162 API (auth 48, profiles 32, authorization 39, rules), 45 web. Disabling the CSRF check, block rule, EXIF stripping, session revocation, email-change ownership, lockout and the follow-request gate each makes a test fail (mutation-checked).
* Real-browser run (Chromium, mobile viewport): register → verify → sign in → onboarding → profile → settings, anonymous view, not-found.

## Stored but not yet enforceable
Messaging, invitations, discovery and notifications do not exist yet. Their preferences are saved, and the enforcement helpers (`contactAllowed`, `discoverable`) are unit-tested, but nothing acts on them until those features ship. The UI says so.

## Data and retention
| Data | Where | Who can read | Retention / deletion |
| --- | --- | --- | --- |
| Email, password hash | Postgres (`users`, `user_credentials`) | Owner (email only); never exposed | Deleted at purge (30 days after deletion request) |
| Session token hash, truncated IP (/24, /48), user agent | Postgres | Owner (own sessions) | Expire at 30 days or on revoke |
| Profile fields, preferences | Postgres | Per privacy settings | Purge |
| Avatar, voice introduction | Object storage (local disk in dev) | Via API, per privacy settings only | Replaced/removed on request; purge |
Third parties: only the SMTP provider you configure (receives email address and link). No voice leaves your infrastructure.

## Limitations (honest list)
* No 2FA/recovery codes, CAPTCHA, or leaked-password (HIBP) check; no sign-in alert emails.
* **Terms/privacy text and the age gate (16, self-declared) are drafts needing legal review.**
* SMTP was verified only against a local plaintext sink, not a real provider (TLS/auth untested).
* Local-disk storage is not production-grade; an S3 driver is needed. The purge job (`pnpm --filter @veya/api purge`) must be scheduled.
* Usernames can be recycled after change/deletion. Display names are not look-alike-checked.
* Lockout allows targeted login denial (password reset still works). Rate limits are in-memory per instance (ADR 0008).
* Voice-intro import trusts the voice engine's saved ids (the engine has no ownership model).
* Profiles have no posts yet. Profile pages are client-rendered and not indexed.
* Not tested on real iOS/Android devices or Safari.

## Manual configuration
* `EMAIL_TRANSPORT=smtp`, `SMTP_URL`, `EMAIL_FROM` (production refuses to start without them; `log` prints links and is dev-only).
* Serve web and API same-site over HTTPS; set `WEB_ORIGIN` exactly; `TRUST_PROXY=true` behind a proxy.
* `STORAGE_DIR` (dev) or implement S3; `VOICE_ENGINE_URL` only if importing musical intros.
* Schedule `purge`; set `DELETION_GRACE_DAYS` as legally required.
* Replace draft terms (`TERMS_VERSION`) and review the minimum age.
