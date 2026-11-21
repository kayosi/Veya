# 0009 — WebRTC for live voice (planned)
**Status:** partly implemented — 1:1 calls (P2P WebRTC, WebSocket signaling, TURN credentials) are in [ADR 0013](0013-talk-messaging-and-live-calls.md). SFU for group calls remains proposed and unbuilt.

**Decision:** WebRTC with Opus; WebSocket signaling in the `realtime` module; mandatory TURN; SFU for small groups. Live audio is never routed through the musical-processing engine. **Open:** SFU choice (LiveKit vs mediasoup vs managed). Not implemented.
