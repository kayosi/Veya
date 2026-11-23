"use client";

import type { PostDto } from "@veya/shared";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { useAuth } from "@/lib/auth";
import { expressApi, type FeedScope } from "@/lib/express-client";
import { Button } from "../Button";
import { StatePanel } from "../StatePanel";
import styles from "./express.module.css";
import { PostCard } from "./PostCard";

const TABS: { id: FeedScope; label: string; auth: boolean }[] = [
  { id: "latest", label: "Latest", auth: false },
  { id: "active", label: "Conversations", auth: false },
  { id: "challenges", label: "Challenges", auth: false },
  { id: "following", label: "Following", auth: true },
  { id: "mine", label: "Yours", auth: true },
];

/** Posts in time order. There is no ranking: what you see is what people shared, newest first. */
export function PostList({
  scope,
  username,
  signedIn,
  empty,
}: {
  scope: FeedScope;
  username?: string;
  signedIn: boolean;
  empty: { title: string; description: string };
}) {
  const [posts, setPosts] = useState<PostDto[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [more, setMore] = useState(false);

  const load = useCallback(
    async (cursor?: string | null) => {
      try {
        const page = await expressApi.feed(scope, { ...(username ? { username } : {}), cursor });
        setPosts((p) =>
          cursor ? [...p, ...page.posts.filter((n) => !p.some((o) => o.id === n.id))] : page.posts,
        );
        setNext(page.nextCursor);
        setState("ready");
      } catch {
        setState("error");
      } finally {
        setMore(false);
      }
    },
    [scope, username],
  );
  useEffect(() => {
    setState("loading");
    setPosts([]);
    void load();
  }, [load]);

  const replace = useCallback(
    (p: PostDto) => setPosts((l) => l.map((o) => (o.id === p.id ? p : o))),
    [],
  );
  const remove = useCallback((id: string) => setPosts((l) => l.filter((o) => o.id !== id)), []);

  if (state === "loading") return <StatePanel kind="loading" title="Loading posts…" />;
  if (state === "error")
    return (
      <StatePanel
        kind="error"
        title="We couldn't load posts"
        description="Check your connection and try again."
        action={
          <Button
            onClick={() => {
              setState("loading");
              void load();
            }}
          >
            Try again
          </Button>
        }
      />
    );
  if (posts.length === 0)
    return <StatePanel kind="empty" title={empty.title} description={empty.description} />;
  return (
    <>
      <ul className={styles.list}>
        {posts.map((p) => (
          <li key={p.id}>
            <PostCard post={p} onChange={replace} onDeleted={remove} signedIn={signedIn} />
          </li>
        ))}
      </ul>
      {next ? (
        <Button
          variant="secondary"
          disabled={more}
          onClick={() => {
            setMore(true);
            void load(next);
          }}
        >
          {more ? "Loading…" : "Show more"}
        </Button>
      ) : null}
    </>
  );
}

export function FeedPage({ initialTab }: { initialTab?: string }) {
  const { status } = useAuth();
  const signedIn = status === "signedIn";
  const start = TABS.find((t) => t.id === initialTab && (signedIn || !t.auth))?.id ?? "latest";
  const [tab, setTab] = useState<FeedScope>(start);
  // A deep link such as ?tab=following arrives before the session is known: adopt it once it is.
  const [adopted, setAdopted] = useState(start === initialTab);
  useEffect(() => {
    if (adopted || status === "loading") return;
    setAdopted(true);
    if (start !== tab) setTab(start);
  }, [adopted, status, start, tab]);
  const tabs = TABS.filter((t) => signedIn || !t.auth);
  return (
    <div className={styles.page}>
      <div className={styles.row}>
        <h1 className={styles.grow}>Express</h1>
        <Link href="/express/new">
          <Button>Share</Button>
        </Link>
      </div>
      <div className={styles.tabs} role="tablist" aria-label="Feed">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            className={`${styles.tab} ${tab === t.id ? styles.tabOn : ""}`}
            onClick={() => setTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>
      <PostList
        key={tab}
        scope={tab}
        signedIn={signedIn}
        empty={
          tab === "mine"
            ? {
                title: "You haven't shared anything yet",
                description: "Say something with your voice, a few words or a short video.",
              }
            : tab === "following"
              ? {
                  title: "Nothing from people you follow yet",
                  description:
                    "Follow people in Meet and their posts will show up here, newest first.",
                }
              : tab === "active"
                ? {
                    title: "No lively conversations right now",
                    description: "Threads with several people replying lately show up here.",
                  }
                : tab === "challenges"
                  ? {
                      title: "No open challenges",
                      description: "Share a voice challenge and invite people to answer it.",
                    }
                  : {
                      title: "No public posts yet",
                      description: "Be the first to share something.",
                    }
        }
      />
    </div>
  );
}
