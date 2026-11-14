# 0008 — In-memory rate limiting for now
**Status:** accepted (temporary)

**Decision:** `@fastify/rate-limit` with the default in-memory store, applied globally including unknown routes. **Limitation:** per-instance; ineffective across multiple instances. **Revisit:** when running more than one API instance, use a shared store. Auth endpoints will need stricter, separate limits.
