"use client";

import { MAX_REPLY_VOICE_SECONDS, type PostDto, REPLY_TEXT_MAX } from "@veya/shared";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { useAuth } from "@/lib/auth";
import { expressApi, newClientId } from "@/lib/express-client";
import { IdentityError } from "@/lib/identity-client";
import { Button } from "../Button";
import { StatePanel } from "../StatePanel";
import styles from "./express.module.css";
import { PostCard } from "./PostCard";
import { VoiceCapture, type VoiceSource } from "./VoiceCapture";

/** A post and its replies in conversation order: text, natural voice and musical voice side by side. */
export function ThreadView({ id }: { id: string }) {
  const { status } = useAuth();
  const signedIn = status === "signedIn";
  const [root, setRoot] = useState<PostDto | null>(null);
  const [replies, setReplies] = useState<PostDto[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "missing" | "error">("loading");

  const load = useCallback(async () => {
    try {
      const { post } = await expressApi.get(id);
      // A link to a reply opens its thread.
      const rootId = post.parentId ?? post.id;
      const [r, page] = await Promise.all([
        post.parentId ? expressApi.get(rootId).then((x) => x.post) : post,
        expressApi.replies(rootId),
      ]);
      setRoot(r);
      setReplies(page.replies);
      setNext(page.nextCursor);
      setState("ready");
    } catch (e) {
      setState(e instanceof IdentityError && e.status === 404 ? "missing" : "error");
    }
  }, [id]);
  useEffect(() => {
    void load();
  }, [load]);

  const loadMore = async () => {
    if (!root || !next) return;
    const page = await expressApi.replies(root.id, next);
    setReplies((l) => [...l, ...page.replies.filter((n) => !l.some((o) => o.id === n.id))]);
    setNext(page.nextCursor);
  };
  const added = (r: PostDto) => {
    setReplies((l) => (l.some((o) => o.id === r.id) ? l : [...l, r]));
    setRoot((p) => (p ? { ...p, replyCount: p.replyCount + 1 } : p));
  };

  if (state === "loading") return <StatePanel kind="loading" title="Loading…" />;
  if (state === "missing" || !root)
    return (
      <StatePanel
        kind="empty"
        title="This post isn't available"
        description="It may have been deleted, or it's shared with a different audience."
        action={
          <Link href="/express">
            <Button>Back to Express</Button>
          </Link>
        }
      />
    );
  if (state === "error")
    return (
      <StatePanel
        kind="error"
        title="We couldn't load this"
        description="Check your connection and try again."
        action={<Button onClick={() => void load()}>Try again</Button>}
      />
    );

  return (
    <div className={styles.page}>
      <Link href="/express" className={styles.link}>
        ← Express
      </Link>
      <PostCard
        post={root}
        inThread
        signedIn={signedIn}
        onChange={setRoot}
        onDeleted={() => {
          window.location.assign("/express");
        }}
      />
      <h2>
        {root.replyCount === 0
          ? "No replies yet"
          : `${root.replyCount} ${root.replyCount === 1 ? "reply" : "replies"}`}
      </h2>
      <ul className={styles.list}>
        {replies.map((r) => (
          <li key={r.id}>
            <PostCard
              post={r}
              inThread
              signedIn={signedIn}
              threadOwner={root.mine}
              onChange={(p) => setReplies((l) => l.map((o) => (o.id === p.id ? p : o)))}
              onDeleted={(rid) => {
                setReplies((l) => l.filter((o) => o.id !== rid));
                setRoot((p) => (p ? { ...p, replyCount: Math.max(0, p.replyCount - 1) } : p));
              }}
            />
          </li>
        ))}
      </ul>
      {next ? (
        <Button variant="secondary" onClick={() => void loadMore()}>
          Show more replies
        </Button>
      ) : null}
      {root.status !== "published" ? null : signedIn ? (
        root.canReply ? (
          <ReplyComposer rootId={root.id} onAdded={added} />
        ) : (
          <p className={styles.muted} role="status">
            The author has limited who can reply to this post.
          </p>
        )
      ) : (
        <p className={styles.muted}>
          <Link href={`/login?next=${encodeURIComponent(`/p/${root.id}`)}`}>Sign in</Link> to reply.
        </p>
      )}
    </div>
  );
}

function ReplyComposer({ rootId, onAdded }: { rootId: string; onAdded: (p: PostDto) => void }) {
  const [text, setText] = useState("");
  const [voice, setVoice] = useState<VoiceSource | null>(null);
  const [mode, setMode] = useState<"text" | "voice">("text");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const attempt = useRef(newClientId());

  const send = async () => {
    setBusy(true);
    setError(null);
    try {
      let reply: PostDto;
      if (mode === "text") reply = (await expressApi.reply(rootId, text, attempt.current)).reply;
      else if (voice?.kind === "recording")
        reply = (await expressApi.replyVoice(rootId, voice.blob, attempt.current)).reply;
      else if (voice?.kind === "musical")
        reply = (await expressApi.replyImport(rootId, voice.savedId, attempt.current)).reply;
      else return;
      onAdded(reply);
      setText("");
      setVoice(null);
      attempt.current = newClientId();
    } catch (e) {
      setError(
        e instanceof IdentityError ? e.message : "We couldn't send that reply. Please try again.",
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className={styles.form}
      aria-label="Reply"
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
    >
      <div className={styles.tabs} role="tablist" aria-label="Reply with">
        {(["text", "voice"] as const).map((m) => (
          <button
            key={m}
            type="button"
            role="tab"
            aria-selected={mode === m}
            className={`${styles.tab} ${mode === m ? styles.tabOn : ""}`}
            onClick={() => setMode(m)}
            disabled={busy}
          >
            {m === "text" ? "Write" : "Speak"}
          </button>
        ))}
      </div>
      {mode === "text" ? (
        <textarea
          className={styles.field}
          rows={2}
          maxLength={REPLY_TEXT_MAX}
          aria-label="Your reply"
          placeholder="Write a reply"
          value={text}
          onChange={(e) => setText(e.target.value)}
          disabled={busy}
        />
      ) : (
        <VoiceCapture
          maxSeconds={MAX_REPLY_VOICE_SECONDS}
          value={voice}
          disabled={busy}
          onChange={(v) => {
            setVoice(v);
            attempt.current = newClientId();
          }}
        />
      )}
      {error ? (
        <p className={styles.error} role="alert">
          {error}
        </p>
      ) : null}
      <div className={styles.actions}>
        <Button
          type="submit"
          disabled={busy || (mode === "text" ? text.trim() === "" : voice === null)}
        >
          {busy ? "Sending…" : "Reply"}
        </Button>
      </div>
    </form>
  );
}
