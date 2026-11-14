# 0005 — Cursor pagination only
**Status:** accepted

**Decision:** list endpoints use opaque cursors (`pageQuerySchema`), never offset/limit. **Why:** stable results while feeds and inboxes change; scales with proper indexes.
