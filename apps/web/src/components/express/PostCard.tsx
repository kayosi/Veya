"use client";

import {
  type Audience,
  CAPTION_MAX,
  POST_TEXT_MAX,
  type PostDto,
  REPLY_TEXT_MAX,
  type ReplyPolicy,
} from "@veya/shared";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { communityApi } from "@/lib/community-client";
import { AUDIENCE_LABEL, clock, expressApi, REPLY_POLICY_LABEL } from "@/lib/express-client";
import { IdentityError, mediaSrc } from "@/lib/identity-client";
import { shortWhen } from "@/lib/talk-utils";
import { Avatar } from "../Avatar";
import { Button } from "../Button";
import { ReportDialog } from "../talk/ReportDialog";
import { EngagementBar } from "./EngagementBar";
import styles from "./express.module.css";
import { PostBody } from "./PostBody";
import { mediaTracking, usePostTracking } from "./usePostTracking";

export interface PostCardProps {
  post: PostDto;
  /** Called with the fresh server copy after an edit, publish or processing update. */
  onChange: (post: PostDto) => void;
  onDeleted: (id: string) => void;
  /** In a thread, the root is shown without a "view thread" link. */
  inThread?: boolean;
  /** True when the signed-in person owns the thread this reply sits in (they may delete any reply). */
  threadOwner?: boolean;
  /** The viewer moderates the community this post belongs to (they may remove it, with a reason). */
  moderator?: boolean;
  signedIn: boolean;
}

/** One post or reply: text, a voice recording (natural or musical) or a video. */
export function PostCard({
  post,
  onChange,
  onDeleted,
  inThread,
  threadOwner,
  moderator,
  signedIn,
}: PostCardProps) {
  const [mode, setMode] = useState<"view" | "edit" | "delete" | "report" | "modremove">("view");
  const [reason, setReason] = useState("");
  const card = useRef<HTMLElement>(null);
  usePostTracking(card, post, signedIn);
  const [text, setText] = useState(post.body ?? "");
  const [audience, setAudience] = useState<Audience>(post.audience ?? "public");
  const [policy, setPolicy] = useState<ReplyPolicy>(post.replyPolicy ?? "everyone");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isReply = post.parentId !== null;
  const max = post.kind !== "text" ? CAPTION_MAX : isReply ? REPLY_TEXT_MAX : POST_TEXT_MAX;

  // A video being processed: ask the server every few seconds until it settles.
  useEffect(() => {
    if (post.status !== "processing" || !post.mine) return;
    let stop = false;
    const tick = async () => {
      try {
        const { post: fresh } = await expressApi.get(post.id);
        if (!stop && fresh.status !== "processing") onChange(fresh);
      } catch {
        /* keep trying; the card stays in "processing" */
      }
    };
    const t = window.setInterval(() => void tick(), 2500);
    return () => {
      stop = true;
      window.clearInterval(t);
    };
  }, [post.id, post.status, post.mine, onChange]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof IdentityError ? e.message : "That didn't work. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  const canDelete = post.mine || (isReply && threadOwner);
  return (
    <article
      ref={card}
      className={`${styles.card} ${isReply ? styles.reply : ""}`}
      aria-label={`Post by ${post.author.displayName}`}
    >
      {post.repostedBy ? (
        <p className={styles.muted}>
          <Link href={`/u/${post.repostedBy.username}`}>{post.repostedBy.displayName}</Link> shared
          this
        </p>
      ) : null}
      <div className={styles.head}>
        <Avatar
          name={post.author.displayName}
          src={mediaSrc(post.author.avatarUrl ?? undefined)}
          size="sm"
        />
        <div className={styles.grow}>
          <Link href={`/u/${post.author.username}`} className={styles.who}>
            {post.author.displayName}
          </Link>{" "}
          <span className={styles.muted}>
            @{post.author.username} · {shortWhen(post.publishedAt ?? post.createdAt)}
            {post.editedAt ? " · edited" : ""}
          </span>
        </div>
        {post.mine && post.audience ? (
          <span className={styles.tag}>{AUDIENCE_LABEL[post.audience]}</span>
        ) : null}
        {post.community ? (
          <Link href={`/c/${post.community.slug}`} className={styles.tag}>
            {post.community.name}
          </Link>
        ) : null}
        {post.status === "draft" ? <span className={styles.tag}>Draft</span> : null}
        {post.challenge ? (
          <span className={`${styles.tag} ${styles.tagMusical}`}>Challenge</span>
        ) : null}
      </div>

      {mode === "edit" ? (
        <form
          className={styles.form}
          aria-label="Edit post"
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => {
              const patch: { body?: string; audience?: Audience; replyPolicy?: ReplyPolicy } = {
                body: text,
              };
              if (!isReply && policy !== post.replyPolicy) patch.replyPolicy = policy;
              if (!isReply && audience !== post.audience) patch.audience = audience;
              onChange((await expressApi.update(post.id, patch)).post);
              setMode("view");
            });
          }}
        >
          <label>
            <span className={styles.muted}>{post.kind === "text" ? "Text" : "Caption"}</span>
            <textarea
              className={styles.field}
              rows={3}
              maxLength={max}
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
          </label>
          {!isReply ? (
            <label>
              <span className={styles.muted}>Who can see this</span>
              <select
                className={styles.field}
                value={audience}
                onChange={(e) => setAudience(e.target.value as Audience)}
              >
                {(Object.keys(AUDIENCE_LABEL) as Audience[]).map((a) => (
                  <option key={a} value={a}>
                    {AUDIENCE_LABEL[a]}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          {!isReply ? (
            <label>
              <span className={styles.muted}>Who can reply</span>
              <select
                className={styles.field}
                value={policy}
                onChange={(e) => setPolicy(e.target.value as ReplyPolicy)}
              >
                {(Object.keys(REPLY_POLICY_LABEL) as ReplyPolicy[]).map((a) => (
                  <option key={a} value={a}>
                    {REPLY_POLICY_LABEL[a]}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          <div className={styles.actions}>
            <Button type="submit" disabled={busy || (post.kind === "text" && text.trim() === "")}>
              Save
            </Button>
            <Button variant="ghost" onClick={() => setMode("view")}>
              Cancel
            </Button>
          </div>
        </form>
      ) : (
        <>
          {post.body ? <PostBody text={post.body} /> : null}
          {post.image ? (
            // biome-ignore lint/performance/noImgElement: media comes from the access-checked API, not the Next image optimizer
            <img
              className={styles.photo}
              src={mediaSrc(post.image.url)}
              alt="Attached to the post"
              loading="lazy"
            />
          ) : null}
          {post.voice ? (
            <div>
              <div className={styles.row}>
                <span
                  className={`${styles.tag} ${post.voice.kind === "musical" ? styles.tagMusical : ""}`}
                >
                  {post.voice.kind === "musical" ? "Musical voice" : "Natural voice"}
                </span>
                <span className={styles.muted}>{clock(post.voice.seconds)}</span>
              </div>
              <audio
                className={styles.audio}
                controls
                preload="none"
                src={mediaSrc(post.voice.url)}
                {...mediaTracking(post.id, signedIn && !post.mine)}
              />
            </div>
          ) : null}
          {post.video ? (
            <video
              className={styles.media}
              controls
              playsInline
              preload="metadata"
              {...mediaTracking(post.id, signedIn && !post.mine)}
              poster={mediaSrc(post.video.thumbUrl)}
              src={mediaSrc(post.video.url)}
              aria-label={`Video, ${clock(post.video.seconds)}`}
            />
          ) : null}
          {post.status === "processing" ? (
            <p className={styles.muted} role="status">
              Processing your video… this usually takes under a minute. Only you can see it until
              it's ready.
            </p>
          ) : null}
          {post.status === "failed" ? (
            <p className={styles.error} role="alert">
              {post.failure ?? "Processing failed."} Delete this and upload it again.
            </p>
          ) : null}
        </>
      )}

      {error ? (
        <p className={styles.error} role="alert">
          {error}
        </p>
      ) : null}

      {mode === "delete" ? (
        <div className={styles.form} role="alertdialog" aria-label="Delete post">
          <strong>Delete this {isReply ? "reply" : "post"}?</strong>
          <p className={styles.muted}>
            {isReply ? "" : "Replies and the recording or video are deleted too. "}This can't be
            undone.
          </p>
          <div className={styles.actions}>
            <Button
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  await expressApi.remove(post.id);
                  onDeleted(post.id);
                })
              }
            >
              Delete
            </Button>
            <Button variant="ghost" onClick={() => setMode("view")}>
              Keep it
            </Button>
          </div>
        </div>
      ) : null}
      {mode === "report" ? (
        <ReportDialog
          target="post"
          id={post.id}
          username={post.author.username}
          onClose={() => setMode("view")}
        />
      ) : null}

      {mode === "view" && signedIn && post.status === "published" ? (
        <EngagementBar post={post} onChange={onChange} />
      ) : null}
      {mode === "view" ? (
        <div className={styles.actions}>
          {post.status === "draft" ? (
            <Button
              disabled={busy}
              onClick={() =>
                void run(async () => onChange((await expressApi.publish(post.id)).post))
              }
            >
              Publish
            </Button>
          ) : null}
          {!inThread && post.status === "published" ? (
            <Link href={`/p/${post.id}`} className={styles.link}>
              {post.replyCount > 0
                ? `${post.replyCount} ${post.replyCount === 1 ? "reply" : "replies"}`
                : "Reply"}
            </Link>
          ) : null}
          {post.mine && post.status !== "processing" && post.status !== "failed" ? (
            <Button
              variant="ghost"
              onClick={() => {
                setText(post.body ?? "");
                setMode("edit");
              }}
            >
              Edit
            </Button>
          ) : null}
          {canDelete ? (
            <Button variant="ghost" onClick={() => setMode("delete")}>
              Delete
            </Button>
          ) : null}
          {!post.mine && signedIn ? (
            <Button variant="ghost" onClick={() => setMode("report")}>
              Report
            </Button>
          ) : null}
          {moderator && post.community && !post.mine ? (
            <Button variant="ghost" onClick={() => setMode("modremove")}>
              Remove (moderator)
            </Button>
          ) : null}
        </div>
      ) : null}
      {mode === "modremove" && post.community ? (
        <form
          className={styles.form}
          aria-label="Remove from community"
          onSubmit={(e) => {
            e.preventDefault();
            const slug = post.community?.slug;
            if (!slug) return;
            void run(async () => {
              await communityApi.removePost(slug, post.id, reason.trim());
              onDeleted(post.id);
            });
          }}
        >
          <label>
            <span className={styles.muted}>Reason (kept in the moderation log)</span>
            <input
              className={styles.field}
              value={reason}
              maxLength={200}
              onChange={(e) => setReason(e.target.value)}
              disabled={busy}
            />
          </label>
          {error ? (
            <p className={styles.error} role="alert">
              {error}
            </p>
          ) : null}
          <div className={styles.actions}>
            <Button type="submit" disabled={busy || reason.trim().length < 2}>
              Remove post
            </Button>
            <Button variant="ghost" onClick={() => setMode("view")} disabled={busy}>
              Cancel
            </Button>
          </div>
        </form>
      ) : null}
    </article>
  );
}
