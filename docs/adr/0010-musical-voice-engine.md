# 0010 — Musical voice engine: classical DSP, separate Python service
**Status:** accepted for the prototype; production design pending human validation

**Context:** The musical voice is VEYA's differentiator and its biggest technical risk (risks.md #1). Requirements:
keep words, identity and emotion; no voice cloning; low cost; privacy-conscious.

**Decision:**
1. Prototype with **classical DSP**: WORLD pitch/spectral analysis plus **TD-PSOLA** (own implementation) to
   re-pitch and re-time the speaker's own voice, scale snapping from the speaker's own median pitch,
   original synthesised drums/pad (no samples), and backing voices made from the speaker's own syllables.
   No neural voice model, so no cloning surface, no GPU, no per-minute API cost.
2. A **separate Python service** (`services/voice-engine`), not a Node module: the audio stack is Python/C. It talks
   to the web app over a small HTTP API. A transform registry with parameter metadata means the UI is generated from
   `/v1/modes` and new modes need no UI change. This is a pragmatic exception to "single deployable", to be
   revisited when a job queue and storage exist.
3. Natural speech is always available, the original is never modified, results are kept only if the user keeps
   them; everything else is deleted after a TTL.
4. Safety nets are proxies: a timbre-drift guard that softens extreme results. Quality claims require human tests.
5. GPL-licensed libraries are not used in the shipped engine (research.md).

**Consequences:** fast and cheap (~0.07× real time), private by construction, but less musical than neural
approaches could be. If listening tests say it is not musical enough, evaluate a neural stage with explicit
consent and anti-impersonation safeguards. Real-time musical voice remains out of scope.
