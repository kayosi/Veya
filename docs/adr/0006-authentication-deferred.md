# 0006 — Authentication approach deferred
**Status:** superseded by [0011](0011-authentication-and-identity.md)

**Options:** (a) self-hosted email + password/passkeys using a vetted library; (b) managed identity provider; (c) OAuth only (Google/Apple). Phone/SMS verification is costly and abuse-prone globally. **Constraint:** whichever is chosen, credentials live in separate tables from `users`; sessions are revocable; all authorization is enforced server-side. **Not decided here** because it is security-critical and depends on market and budget.
