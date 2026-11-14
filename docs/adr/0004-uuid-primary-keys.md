# 0004 — UUID primary keys
**Status:** accepted (revisit)

**Decision:** `uuid` keys via `gen_random_uuid()` (v4). **Trade-off:** random keys hurt index locality on very large, insert-heavy tables (messages, notifications). **Revisit:** switch to UUIDv7 (`uuidv7()` in PostgreSQL 18, or app-generated) before those tables are created; existing small tables need not change.
