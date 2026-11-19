# 0011 — Authentication and user identity

**Status:** accepted (supersedes 0006). Implemented in Prompt 3.

## Decision
Self-hosted email + password, with **server-side opaque sessions** in an HttpOnly cookie.

* **Passwords:** Argon2id (`@node-rs/argon2`, 19 MiB, t=2, p=1), NFKC-normalised. Min 10, max 128 characters, small common-password list, no composition rules, rejects the email local part or username. Plaintext is never stored or logged.
* **Sessions:** 256-bit random token; only its SHA-256 is stored. Cookie `veya_session` (`__Host-veya_session` + `Secure` in production), `HttpOnly`, `SameSite=Lax`. Absolute lifetime 30 days, idle timeout 14 days, 20 sessions per user. A password reset or change revokes the other sessions. Chosen over JWTs because they must be revocable.
* **CSRF:** unsafe methods with a cookie must carry an `Origin` in `WEB_ORIGIN`; a missing Origin with a cookie is rejected.
* **Email tokens** (verify, reset, email change): 256-bit random, hashed, single-use; 24 h (reset: 1 h).
* **Enumeration:** registration, forgot-password, resend and change-email give identical responses whether or not the email exists; login uses a dummy hash and one generic 401; throttling is keyed by `sha256(email)`.
* **Authorization:** one pure module (`modules/users/visibility.ts`) decides profile access (none/limited/full), contact and discoverability. Every `/v1/me/*` route uses the session user id; request schemas are strict and reject `userId`/`status`.
* **Deletion:** soft (30-day grace, profile hidden, sessions revoked, cancel by signing in), then `purgeAccounts` hard-deletes rows and files.

## Why not a managed provider or OAuth/phone now
Phone/SMS is costly and abuse-prone globally; OAuth-only excludes people without those accounts. A provider can be added later: credentials live in their own table, separate from `users`.

## Consequences
* Web and API must be **same-site** (e.g. `app.` and `api.` under one domain) for the cookie to be sent.
* We own the abuse surface: no 2FA, CAPTCHA or breach-password check yet (see docs/identity.md).
