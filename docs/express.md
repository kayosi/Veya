# EXPRESS: publishing, replies and media

What exists, what is only configured, and what is not built. Everything below marked **Working** was exercised by the tests listed at the end.

## What people can do
| Capability | State |
| --- | --- |
| Voice post: record in the browser, **preview before publishing**, caption, audience, publish | **Working** (natural voice) |
| Musical voice post: choose a result kept in the Voice studio (real engine), caption, audience | **Working**. Only the processed result is fetched; originals never leave the engine |
| Text post (≤ 1000 chars), optional single photo (WebP, ≤ 1280 px, EXIF/GPS removed), **drafts**, edit, delete | **Working** |
| Video post: file upload (MP4/MOV/WebM ≤ 60 MB, ≤ 60 s), progress bar, validation, transcode to H.264/AAC MP4 ≤ 1280 px, poster, playback | **Working**. Upload from a file picker; in-browser camera recording is not built |
| Replies: text (≤ 500), natural voice (≤ 60 s), musical voice, in one continuous thread | **Working**. Video replies are intentionally not offered |
| Audience: Everyone, Followers, Only me; change it later | **Working** |
| Feeds: Latest (public), Following, Yours, per-profile posts, thread pages, load more | **Working**, newest first, no ranking |
| Delete own post (with replies and files); post owner deletes replies under it | **Working** |
| Report a post (snapshot + evidence copy, optional block) | **Working** (no moderation console) |
| Share the **original** recording alongside a musical one | **Not built** (roadmap; needs a retained, consented original) |
| Notifications for replies, mentions, reactions/likes, search, hashtags, transcripts/captions | **Not built** |
| Resumable chunked uploads, in-browser video recording, trimming/editing | **Not built** |
| Durable background queue for video, a separate transcoding worker | **Not built** (in-process queue) |
| S3-compatible storage | **Implemented, tested only against a stub S3 server**; a real bucket needs manual verification |
| CDN / signed media URLs | **Not built** (see "Delivery") |

## Who can see what
The rule lives in one SQL predicate (`apps/api/src/modules/express/access.ts`), used by feeds, single posts, replies, media and reports.

* The author always sees their own posts in any state (draft, processing, failed, private).
* Others see a post only if it is **published**, its author's account is active and onboarded, **neither has blocked the other**, and:
  * audience **Everyone** and the author's *profile visibility* allows them (public → anyone, including signed-out visitors; members → any signed-in person; followers → active followers), or
  * audience **Followers** and they actively follow the author.
* **Only me** is author-only. A pending follow request gives no access.
* A reply is visible to whoever can see its root, except authors the viewer has blocked (or who blocked them) are hidden.
* A hidden post returns the same 404 as a missing one, so its existence is not revealed.

## Privacy and data handling (voice posts are personal data)
| Question | Answer |
| --- | --- |
| Where is audio processed? | Uploads: on the API host with ffmpeg (normalised to mono MP3, 24 kHz/64 kbps). Musical results: produced earlier by the voice engine you run; the API fetches the kept result from it. |
| Where is it stored? | In object storage under `posts/{postId}/…` (local disk by default; S3-compatible when configured). Never in PostgreSQL. |
| Who can access it? | Per the visibility rule above, checked on every request. Operators with storage access can read files; **posts are not end-to-end encrypted**. |
| Third parties? | None unless you configure an S3-compatible provider. No analytics, no AI vendors. |
| Retention | Until the author deletes the post or the account is purged (grace period then purge job). Failed/stuck uploads: removed after 24 h. Report evidence copies: existing report retention. |
| Deleting | Author deletes a post → row, replies and **all files** are removed immediately. A browser that already cached public media may keep it up to 5 minutes. Report evidence copies outlive the post by design. |
| Voice cloning | Not present. Musical processing changes delivery, not identity. |
| Location | Never collected by posts. Video/photo metadata (including GPS) is stripped. |

## Media pipeline
* **Voice upload:** ≤ 16 MB, ≤ 180 s (replies ≤ 60 s). Container sniffed from bytes, probed with a forced demuxer, audio-only, then re-encoded. Browser recordings with no header duration are measured after decoding.
* **Image:** JPEG/PNG/WebP only, ≤ 8 MB, no animation, 60 MP decode cap; re-encoded to WebP ≤ 1280 px, auto-rotated, metadata dropped.
* **Video:** streamed to disk (limit enforced while streaming), magic-byte sniff, ffprobe, then background ffmpeg: H.264 Main, `crf 26`, `veryfast`, 30 fps cap, AAC 96 kbps, `faststart`, ≤ 1280 px. A 12 Mbit/s 1080p test clip (18.5 MB) became 1.3 MB. Poster: WebP ≤ 640 px.
* **Cost/limits:** `VIDEO_CONCURRENCY` (default 1) and `VIDEO_QUEUE_MAX` (default 8). Beyond that new uploads get a clear 503 instead of unbounded work. Rates: posts 30/h, replies 60/h, videos 10/day per person.
* **Failure handling:** processing failures mark the post `failed` with a safe message (internal errors are never shown), remove partial files, and the author can retry with the same file (same `clientId`) or delete it. A restart marks in-flight videos failed.

## Delivery, storage and CDN
* Routes: `GET /v1/posts/:id/{audio,video,thumb,image}` with Range support, `nosniff`, access checked every time.
* Public published media: `private, max-age=300`. Everything else: `private, no-store`.
* **A shared CDN must not cache these routes** until signed URLs and purge-on-delete exist, otherwise deleted or private media could keep being served.
* For production set `STORAGE_DRIVER=s3` with a **private** bucket (`S3_BUCKET`, `S3_REGION`, optional `S3_ENDPOINT`, `S3_FORCE_PATH_STYLE`, `S3_PREFIX`; credentials via the standard AWS environment/instance role). Next steps for scale: presigned direct upload (so the API never carries 60 MB bodies), streaming reads, CDN with signed URLs, a separate transcoding worker with a durable queue.

## Manual configuration
* ffmpeg/ffprobe on the API host's PATH (with libx264 and AAC). Without them voice/video uploads return 503.
* `VOICE_ENGINE_URL` for musical posts/replies (503 with a clear message otherwise); the web app additionally needs `NEXT_PUBLIC_VOICE_ENGINE_URL` to list kept results.
* `VIDEO_CONCURRENCY`, `VIDEO_QUEUE_MAX`, `STORAGE_DRIVER` and `S3_*` as above.
* Run `pnpm --filter @veya/api db:migrate` (migration 0005) and schedule `pnpm --filter @veya/api purge` daily (it now also sweeps stuck uploads).
* Verify S3 storage against your real bucket before relying on it.

## Known limitations
* `savedId` is a bearer secret: the engine has no accounts, so the API cannot confirm a kept result belongs to the person importing it.
* In-process video queue: lost on restart and not shared between API instances; a separate worker is the fix.
* No resumable upload: a dropped connection restarts the upload (the retry is safe and de-duplicated).
* Videos and audio have no captions or transcripts yet (accessibility gap); the video element is keyboard-operable with native controls.
* Replies cannot carry video or photos; posts carry one photo or one voice or one video.
* No pinned/boosted content, no ranking, no discovery of posts by topic or language yet (Latest is global and chronological).
* Real-device playback (iOS Safari, low-end Android) and slow networks were not tested; only desktop Chromium was driven.
* Editing a post does not keep history. Reply counts are computed per request.

## Tests and what they prove
* **API integration** (`apps/api/test/express.test.ts`, real PostgreSQL, real ffmpeg-made videos, real Range requests): text/draft/edit/delete ownership; 3×3×7 visibility matrix (single post, audio, user feed, latest feed, hidden = missing); suspended and un-onboarded authors; following/mine feeds; block both ways; pagination; voice upload/import/limits/idempotency/media headers/deletion; Chrome-style duration-less WebM; video validation (text, image, audio, too long, too wide, empty), transcode output (codecs, Main profile, ≤1280, faststart, metadata stripped), WebM and portrait video, no-audio video, failed processing → retry with same `clientId`, concurrent duplicate upload, delete during processing, restart recovery and stale sweep, queue-full 503; replies (text/natural/musical, ordering, paging, nesting, access, blocks, owner deletion, cascade); reports with snapshot and evidence; account purge removing posts, replies and files.
* **S3 adapter** (`test/storage-s3.test.ts`): signed requests, prefix, content type, missing → null, key validation — against a stub, **not a real bucket**.
* **Web unit** (`components/express/express.test.tsx`): upload progress/credentials/errors/cancel, file pre-checks, post card states (natural vs musical, processing, failed, edit/delete/report affordances, thread links).
* **Real browsers** (`scripts/e2e-express.cjs`): Chromium with a fake microphone against the real API, the real voice engine and a real `next start` build — 31/31 checks, including recording, preview, publishing, playback, musical publishing from the engine, photo, draft, a dropped video upload and retry (exactly one post), 12 s 1080p transcode to 1280×720 and playback, a second browser replying by text and voice, signed-out reading, private/blocked posts, report evidence, deletion removing files, and no horizontal overflow at 390 px. Run it against a disposable database only.
