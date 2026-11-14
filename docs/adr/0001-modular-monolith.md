# 0001 — Modular monolith
**Status:** accepted

**Context:** Small team, many planned capabilities, high uncertainty. **Decision:** one deployable API with strict module boundaries (own routes/services/schema file; cross-module calls via services). Background workers share the codebase. **Consequences:** simple deploys and transactions; must police boundaries. Extract a module only on measured need; the first expected extraction is the media/voice worker and an SFU for live groups.
