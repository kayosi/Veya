"use client";

import type { ConnectionCard } from "@veya/shared";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { useAuth } from "@/lib/auth";
import { expressApi } from "@/lib/express-client";
import { IdentityError, idApi, mediaSrc } from "@/lib/identity-client";
import { Avatar } from "../Avatar";
import { Button } from "../Button";
import { StatePanel } from "../StatePanel";
import styles from "./ConnectionsList.module.css";
import { RequireAuth } from "./RequireAuth";

export type ListKind = "followers" | "following" | "shared" | "mutuals";
const TITLE: Record<ListKind, string> = {
  followers: "Followers",
  following: "Following",
  shared: "People you both follow",
  mutuals: "Mutual connections",
};
const EMPTY: Record<ListKind, string> = {
  followers: "No followers to show yet.",
  following: "Not following anyone yet.",
  shared: "You don't follow anyone in common yet.",
  mutuals: "People who follow you and whom you follow back will appear here.",
};

/** Followers, following, shared follows or your mutuals, with the viewer's own relationship to each person. */
export function ConnectionsList({ kind, username }: { kind: ListKind; username?: string }) {
  const { status } = useAuth();
  const [items, setItems] = useState<ConnectionCard[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "error" | "private">("loading");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    async (cursor?: string | null) => {
      try {
        const page =
          kind === "mutuals"
            ? await expressApi.mutuals(cursor)
            : await expressApi.connections(kind, username ?? "", cursor);
        setItems((l) =>
          cursor
            ? [...l, ...page.items.filter((n) => !l.some((o) => o.username === n.username))]
            : page.items,
        );
        setNext(page.nextCursor);
        setState("ready");
      } catch (e) {
        setState(e instanceof IdentityError && e.status === 403 ? "private" : "error");
      }
    },
    [kind, username],
  );
  useEffect(() => {
    if (status === "loading") return;
    setState("loading");
    void load();
  }, [load, status]);

  const toggle = async (c: ConnectionCard) => {
    setBusy(c.username);
    setError(null);
    try {
      if (c.following) await idApi.unfollow(c.username);
      else await idApi.follow(c.username);
      await load();
    } catch (e) {
      setError(e instanceof IdentityError ? e.message : "That didn't work. Please try again.");
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className={styles.page}>
      <h1>{TITLE[kind]}</h1>
      {username ? <Link href={`/u/${username}`}>Back to @{username}</Link> : null}
      {username && status === "signedIn" && kind !== "shared" ? (
        <Link href={`/u/${username}/shared`}>People you both follow</Link>
      ) : null}
      {!username ? <Link href="/meet">Find more people</Link> : null}
      {state === "loading" ? <StatePanel kind="loading" title="Loading…" /> : null}
      {state === "private" ? (
        <StatePanel
          kind="empty"
          title="These connections are private"
          description="This person shares them with approved followers."
        />
      ) : null}
      {state === "error" ? (
        <StatePanel
          kind="error"
          title="We couldn't load this list"
          description="Check your connection and try again."
          action={<Button onClick={() => void load()}>Try again</Button>}
        />
      ) : null}
      {state === "ready" && items.length === 0 ? (
        <StatePanel kind="empty" title={EMPTY[kind]} />
      ) : null}
      {state === "ready" && items.length > 0 ? (
        <ul className={styles.list}>
          {items.map((c) => (
            <li key={c.username} className={styles.row}>
              <Avatar name={c.displayName} src={mediaSrc(c.avatarUrl ?? undefined)} size="sm" />
              <div className={styles.grow}>
                <Link href={`/u/${c.username}`}>{c.displayName}</Link>{" "}
                <span className={styles.muted}>@{c.username}</span>
                {c.mutual ? <span className={styles.tag}>Mutual</span> : null}
                {!c.mutual && c.followedBy ? <span className={styles.tag}>Follows you</span> : null}
              </div>
              {status === "signedIn" && !c.isSelf ? (
                <Button
                  variant={c.following ? "secondary" : "primary"}
                  loading={busy === c.username}
                  onClick={() => void toggle(c)}
                >
                  {c.following ? "Following" : "Follow"}
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {error ? (
        <p className={styles.error} role="alert">
          {error}
        </p>
      ) : null}
      {next ? (
        <Button variant="secondary" onClick={() => void load(next)}>
          Show more
        </Button>
      ) : null}
    </div>
  );
}

/** Your own mutual connections: needs a signed-in person, so the guard lives in this client component. */
export function MutualConnections() {
  return <RequireAuth>{() => <ConnectionsList kind="mutuals" />}</RequireAuth>;
}
