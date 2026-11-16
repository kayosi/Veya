# Voice data in the prototype: where it goes

Voice recordings are personal data. This is the factual state of the **prototype**; a production service
needs a legal review, a privacy notice and consent flows that do not exist yet.

| Question | Answer for the prototype |
| --- | --- |
| Where is audio processed? | On the machine running `services/voice-engine`. No cloud service is called. |
| Which third parties receive audio? | **None.** No analytics, no AI API, no CDN. (The browser records locally and sends only to the engine URL you configure.) |
| Where is it stored? | Local disk under `VOICE_ENGINE_DATA_DIR` (default `services/voice-engine/.data`, git-ignored), unencrypted. |
| Who can access it? | Anyone who can reach the engine port. **There is no authentication**; it binds to `127.0.0.1` by default. Do not expose it. |
| How long is it kept? | Uploads and unsaved results are purged after `VOICE_ENGINE_TTL_MINUTES` (default 60). Only results the user explicitly *keeps* are retained, until deleted. |
| How does a user delete? | "Not for me" removes a result; the UI and API delete a recording (`DELETE /v1/recordings/{id}`) or a saved item (`DELETE /v1/saved/{id}`). IDs are unguessable 128-bit random hex. |
| Is it end-to-end encrypted? | **No**, and we do not claim it. |
| Voice cloning / conversion? | **None.** The output is the speaker's own voice, pitch-shifted and mixed with their own shifted copies and synthetic backing. |
| Training data? | Audio is never used for training. |

Before production, the following is required and **not done**: authentication and ownership checks on every
recording; encrypted object storage with per-user access control; retention/deletion that also covers backups
and logs; a consent screen stating exactly the points above; age and region rules (voice can be biometric
data in some jurisdictions); real abuse controls on uploads (the prototype has only a 12 MB size cap, a 60 s duration cap and a bounded job queue; no per-user or per-IP rate limit).
