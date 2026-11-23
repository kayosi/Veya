"use client";

import { type PostDto, REACTION_LABEL, REACTIONS, type ReactionKind } from "@veya/shared";
import Link from "next/link";
import { useState } from "react";
import { expressApi } from "@/lib/express-client";
import { IdentityError } from "@/lib/identity-client";
import { Button } from "../Button";
import styles from "./express.module.css";

const GLYPH: Record<ReactionKind, string> = { like: "👍", love: "❤️", laugh: "😄", moved: "🥹" };

/**
 * Reactions, sharing and moving into a private conversation. Everything here is a request the server
 * decides on; the buttons only show what this person may do (`canReply`, `mine`, `authorFollowing`).
 */
export function EngagementBar({
  post,
  onChange,
}: {
  post: PostDto;
  onChange: (p: PostDto) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [note, setNote] = useState("");

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof IdentityError ? e.message : "That didn't work. Please try again.");
    } finally {
      setBusy(false);
    }
  };
  const refresh = async () => onChange((await expressApi.get(post.id)).post);

  const react = (kind: ReactionKind) =>
    run(async () => {
      if (post.myReaction === kind) await expressApi.unreact(post.id);
      else await expressApi.react(post.id, kind);
      await refresh();
    });

  const canShare = !post.mine && post.parentId === null;
  const total = REACTIONS.reduce((n, k) => n + post.reactions[k], 0);

  return (
    <div className={styles.engage}>
      {/* biome-ignore lint/a11y/useSemanticElements: a styled row of toggle buttons; a fieldset would add default borders */}
      <div className={styles.reactions} role="group" aria-label="Reactions">
        {REACTIONS.map((k) => (
          <button
            key={k}
            type="button"
            className={`${styles.react} ${post.myReaction === k ? styles.reactOn : ""}`}
            aria-pressed={post.myReaction === k}
            aria-label={`${REACTION_LABEL[k]}, ${post.reactions[k]}`}
            disabled={busy || post.mine}
            title={REACTION_LABEL[k]}
            onClick={() => void react(k)}
          >
            <span aria-hidden="true">{GLYPH[k]}</span>
            {post.reactions[k] > 0 ? <span>{post.reactions[k]}</span> : null}
          </button>
        ))}
        {post.mine && total === 0 ? <span className={styles.muted}>No reactions yet</span> : null}
      </div>
      <div className={styles.actions}>
        {canShare ? (
          <Button
            variant="ghost"
            disabled={busy}
            aria-pressed={post.iReposted}
            onClick={() =>
              void run(async () => {
                if (post.iReposted) await expressApi.unrepost(post.id);
                else {
                  await expressApi.repost(post.id);
                  setNotice("Shared with your followers.");
                }
                await refresh();
              })
            }
          >
            {post.iReposted ? "Shared ✓" : "Share"}
            {post.reposts > 0 ? ` · ${post.reposts}` : ""}
          </Button>
        ) : null}
        {!post.mine && post.authorFollowing === "none" ? (
          <Button
            variant="ghost"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                const { idApi } = await import("@/lib/identity-client");
                const r = await idApi.follow(post.author.username);
                setNotice(r.status === "requested" ? "Follow request sent." : "Following.");
                await refresh();
              })
            }
          >
            Follow {post.author.displayName}
          </Button>
        ) : null}
        {!post.mine && post.status === "published" ? (
          <Button variant="ghost" disabled={busy} onClick={() => setAsking((v) => !v)}>
            Continue privately
          </Button>
        ) : null}
        {post.voice?.kind === "musical" && post.styleShared ? (
          <Link href={`/voice?style=${post.id}&returnTo=/p/${post.id}`} className={styles.link}>
            Use this style
          </Link>
        ) : null}
        {post.challenge && post.parentId === null && post.canReply && !post.mine ? (
          <Link href={`/p/${post.id}#reply`} className={styles.link}>
            Respond to the challenge
          </Link>
        ) : null}
      </div>

      {asking ? (
        <form
          className={styles.form}
          aria-label="Continue privately"
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => {
              const { result } = await expressApi.continuePrivately(post.id, note.trim());
              setAsking(false);
              setNote("");
              setNotice(
                result.kind === "conversation"
                  ? "You already talk with them. Open Messages to carry on."
                  : result.status === "accepted"
                    ? "Conversation started."
                    : "Invitation sent. They can accept or decline, and you'll hear back.",
              );
            });
          }}
        >
          <label>
            <span className={styles.muted}>
              Add a note (optional). They decide whether to accept.
            </span>
            <textarea
              className={styles.field}
              rows={2}
              maxLength={140}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </label>
          <div className={styles.actions}>
            <Button type="submit" disabled={busy}>
              Send invitation
            </Button>
            <Button variant="ghost" onClick={() => setAsking(false)}>
              Cancel
            </Button>
          </div>
        </form>
      ) : null}
      {notice ? (
        <p className={styles.muted} role="status">
          {notice}
        </p>
      ) : null}
      {error ? (
        <p className={styles.error} role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
