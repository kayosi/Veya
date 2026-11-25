"use client";

import {
  type Audience,
  CAPTION_MAX,
  MAX_POST_VOICE_SECONDS,
  POST_TEXT_MAX,
  type ReplyPolicy,
} from "@veya/shared";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useRef, useState } from "react";
import {
  AUDIENCE_LABEL,
  checkVideoFile,
  expressApi,
  newClientId,
  REPLY_POLICY_LABEL,
  type UploadHandle,
  uploadVideo,
} from "@/lib/express-client";
import { IdentityError } from "@/lib/identity-client";
import { Button } from "../Button";
import { RequireAuth } from "../identity/RequireAuth";
import { StatePanel } from "../StatePanel";
import styles from "./express.module.css";
import { VoiceCapture, type VoiceSource } from "./VoiceCapture";

type Tab = "voice" | "text" | "video";
const TABS: { id: Tab; label: string }[] = [
  { id: "voice", label: "Voice" },
  { id: "text", label: "Text" },
  { id: "video", label: "Video" },
];

export function ShareComposer() {
  return (
    <RequireAuth>
      {(me) =>
        me.emailVerified ? (
          <Composer />
        ) : (
          <StatePanel
            kind="empty"
            title="Confirm your email to share"
            description="We sent you a link when you signed up. It keeps VEYA safer for everyone."
          />
        )
      }
    </RequireAuth>
  );
}

const message = (e: unknown, fallback: string) =>
  e instanceof IdentityError ? e.message : fallback;

const PROMPT_TAGS = { daily: "dailytopic", weekly: "musicalchallenge" } as const;
const addTag = (text: string, tag: string) =>
  new RegExp(`(^|\\s)#${tag}\\b`, "i").test(text) ? text : `${text.trim()} #${tag}`.trim();

function Composer() {
  const router = useRouter();
  const params = useSearchParams();
  // ?community=<slug> posts a discussion into that community; ?prompt=daily|weekly answers a prompt.
  const community = params.get("community") || undefined;
  const promptKind = params.get("prompt");
  const promptTag =
    promptKind === "daily" || promptKind === "weekly" ? PROMPT_TAGS[promptKind] : undefined;
  const [tab, setTab] = useState<Tab>("voice");
  const [audience, setAudience] = useState<Audience>("public");
  const [caption, setCaption] = useState("");
  const [replyPolicy, setReplyPolicy] = useState<ReplyPolicy>("everyone");
  const [challenge, setChallenge] = useState(false);
  const [shareStyle, setShareStyle] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [warning, setWarning] = useState<{ id: string; text: string } | null>(null);

  // One id per thing being shared: a retry after a dropped connection can never create a second post.
  const attempt = useRef(newClientId());
  const fresh = () => {
    attempt.current = newClientId();
  };

  // voice
  const [voice, setVoice] = useState<VoiceSource | null>(null);
  // text
  const [text, setText] = useState("");
  const [photo, setPhoto] = useState<File | null>(null);
  // video
  const [file, setFile] = useState<File | null>(null);
  const [progress, setProgress] = useState(0);
  const upload = useRef<UploadHandle | null>(null);

  const done = (id: string) => router.push(`/p/${id}`);
  const tagged = (t: string) => (promptTag ? addTag(t, promptTag) : t);
  const inCommunity = community !== undefined;

  const shareVoice = async () => {
    if (!voice) return;
    const m = {
      audience,
      caption: tagged(caption.trim()),
      clientId: attempt.current,
      replyPolicy,
      challenge: !inCommunity && challenge && audience !== "private",
      ...(community ? { community } : {}),
    };
    const { post } =
      voice.kind === "recording"
        ? await expressApi.voice(voice.blob, m)
        : await expressApi.voiceImport({ savedId: voice.savedId, shareStyle, ...m });
    done(post.id);
  };
  const shareText = async (draft: boolean) => {
    const { post } = await expressApi.createText({
      body: tagged(text),
      audience,
      clientId: attempt.current,
      draft,
      replyPolicy,
      challenge: !inCommunity && challenge && audience !== "private",
      ...(community ? { community } : {}),
    });
    if (photo) {
      try {
        await expressApi.setImage(post.id, photo);
      } catch (e) {
        setWarning({
          id: post.id,
          text: `Your post is ${draft ? "saved" : "live"}, but the photo couldn't be added: ${message(e, "try again from the post")}`,
        });
        return;
      }
    }
    if (draft) router.push("/express?tab=mine");
    else done(post.id);
  };
  const shareVideo = async () => {
    if (!file) return;
    setProgress(0);
    const h = uploadVideo(
      file,
      { audience, caption: caption.trim(), clientId: attempt.current, replyPolicy },
      setProgress,
    );
    upload.current = h;
    done((await h.promise).id);
  };

  const submit = async (kind: "publish" | "draft" = "publish") => {
    setBusy(true);
    setError(null);
    try {
      if (tab === "voice") await shareVoice();
      else if (tab === "text") await shareText(kind === "draft");
      else await shareVideo();
    } catch (e) {
      setError(message(e, "We couldn't share that. Please try again."));
    } finally {
      setBusy(false);
      upload.current = null;
    }
  };

  const pickVideo = (f: File | null) => {
    setError(null);
    setProgress(0);
    if (!f) return setFile(null);
    const problem = checkVideoFile(f);
    if (problem) {
      setFile(null);
      return setError(problem);
    }
    fresh();
    setFile(f);
  };

  const tabs = inCommunity ? TABS.filter((t) => t.id !== "video") : TABS;
  const ready =
    tab === "voice" ? voice !== null : tab === "text" ? text.trim() !== "" : file !== null;

  return (
    <div className={styles.page}>
      <h1>{inCommunity ? "Start a discussion" : "Share something"}</h1>
      {inCommunity ? (
        <p className={styles.muted}>
          This will be shared in the community, visible to whoever can see it.{" "}
          <Link href={`/c/${community}`}>Back to community</Link>
        </p>
      ) : null}
      {promptTag ? (
        <p className={styles.muted}>
          Your answer will be tagged #{promptTag} so others can find it.
        </p>
      ) : null}
      <div className={styles.tabs} role="tablist" aria-label="What are you sharing?">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            className={`${styles.tab} ${tab === t.id ? styles.tabOn : ""}`}
            disabled={busy}
            onClick={() => {
              setTab(t.id);
              setError(null);
            }}
          >
            {t.label}
          </button>
        ))}
      </div>

      <form
        className={styles.form}
        aria-label={`Share a ${tab} post`}
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        {tab === "voice" ? (
          <VoiceCapture
            maxSeconds={MAX_POST_VOICE_SECONDS}
            value={voice}
            disabled={busy}
            onChange={(v) => {
              setVoice(v);
              fresh();
            }}
          />
        ) : null}

        {tab === "text" ? (
          <>
            <label>
              <span className={styles.muted}>What's on your mind?</span>
              <textarea
                className={styles.field}
                rows={5}
                maxLength={POST_TEXT_MAX}
                value={text}
                onChange={(e) => setText(e.target.value)}
                disabled={busy}
              />
            </label>
            <span className={styles.muted}>
              {text.length} / {POST_TEXT_MAX}
            </span>
            <label>
              <span className={styles.muted}>Add a photo (optional)</span>
              <input
                type="file"
                accept="image/jpeg,image/png,image/webp"
                disabled={busy}
                onChange={(e) => setPhoto(e.target.files?.[0] ?? null)}
              />
            </label>
          </>
        ) : null}

        {tab === "video" ? (
          <>
            <label>
              <span className={styles.muted}>Choose a video (up to 60 seconds, 60 MB)</span>
              <input
                type="file"
                accept="video/mp4,video/quicktime,video/webm"
                disabled={busy}
                onChange={(e) => pickVideo(e.target.files?.[0] ?? null)}
              />
            </label>
            {file ? (
              <span className={styles.muted}>
                {file.name} · {(file.size / 1024 / 1024).toFixed(1)} MB
              </span>
            ) : null}
            {busy ? (
              <div role="status">
                <progress
                  className={styles.progress}
                  max={1}
                  value={progress}
                  aria-label="Upload progress"
                />
                <span className={styles.muted}>
                  {progress < 1
                    ? `Uploading ${Math.round(progress * 100)}%`
                    : "Upload done, starting processing…"}
                </span>
              </div>
            ) : null}
          </>
        ) : null}

        {tab !== "text" ? (
          <label>
            <span className={styles.muted}>Caption (optional)</span>
            <textarea
              className={styles.field}
              rows={2}
              maxLength={CAPTION_MAX}
              value={caption}
              onChange={(e) => setCaption(e.target.value)}
              disabled={busy}
            />
          </label>
        ) : null}
        {inCommunity ? null : (
          <label>
            <span className={styles.muted}>Who can see this</span>
            <select
              className={styles.field}
              value={audience}
              onChange={(e) => setAudience(e.target.value as Audience)}
              disabled={busy}
            >
              {(Object.keys(AUDIENCE_LABEL) as Audience[]).map((a) => (
                <option key={a} value={a}>
                  {AUDIENCE_LABEL[a]}
                </option>
              ))}
            </select>
          </label>
        )}

        {inCommunity ? null : (
          <label>
            <span className={styles.muted}>Who can reply</span>
            <select
              className={styles.field}
              value={replyPolicy}
              onChange={(e) => setReplyPolicy(e.target.value as ReplyPolicy)}
              disabled={busy}
            >
              {(Object.keys(REPLY_POLICY_LABEL) as ReplyPolicy[]).map((a) => (
                <option key={a} value={a}>
                  {REPLY_POLICY_LABEL[a]}
                </option>
              ))}
            </select>
          </label>
        )}
        {!inCommunity && tab !== "video" && audience !== "private" ? (
          <label className={styles.row}>
            <input
              type="checkbox"
              checked={challenge}
              disabled={busy}
              onChange={(e) => setChallenge(e.target.checked)}
            />
            <span>Make this a challenge: invite people to answer with their own voice</span>
          </label>
        ) : null}
        {tab === "voice" && voice?.kind === "musical" ? (
          <label className={styles.row}>
            <input
              type="checkbox"
              checked={shareStyle}
              disabled={busy}
              onChange={(e) => setShareStyle(e.target.checked)}
            />
            <span>Let others reuse this musical style (only the style, never your voice)</span>
          </label>
        ) : null}

        {error ? (
          <p className={styles.error} role="alert">
            {error}
            {tab === "video" && file && !busy
              ? " Your video is still selected, so you can retry."
              : ""}
          </p>
        ) : null}
        {warning ? (
          <p role="status">
            {warning.text} <Link href={`/p/${warning.id}`}>View post</Link>
          </p>
        ) : null}

        <div className={styles.actions}>
          <Button type="submit" disabled={busy || !ready}>
            {busy ? "Sharing…" : error && tab === "video" ? "Try again" : "Share"}
          </Button>
          {tab === "text" ? (
            <Button
              variant="secondary"
              disabled={busy || !ready}
              onClick={() => void submit("draft")}
            >
              Save draft
            </Button>
          ) : null}
          {busy && tab === "video" ? (
            <Button variant="ghost" onClick={() => upload.current?.abort()}>
              Cancel upload
            </Button>
          ) : null}
        </div>
      </form>
    </div>
  );
}
