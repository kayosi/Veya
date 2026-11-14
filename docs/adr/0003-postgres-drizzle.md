# 0003 — PostgreSQL + Drizzle
**Status:** accepted

**Context:** Highly relational data (people, follows, conversations). **Decision:** PostgreSQL 16; Drizzle ORM with generated, committed SQL migrations. **Alternatives:** Prisma (heavier runtime, more magic), Kysely (no schema/migration tooling), raw SQL. **Consequences:** typed queries close to SQL; hand-written SQL is still possible for concurrent indexes etc.
