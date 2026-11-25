"use client";

import type { DiscoverPage, FeedKind, PostDto } from "@veya/shared";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { useAuth } from "@/lib/auth";
import { discoverApi, reasonText } from "@/lib/discover-client";
import { expressApi, type FeedScope } from "@/lib/express-client";
import { Button } from "../Button";
import { PromptCard } from "../community/PromptCard";
import { StatePanel } from "../StatePanel";
import styles from "./express.module.css";
import { PostCard } from "./PostCard";

type TabId = FeedScope | "foryou" | "popular";
const KIND_LABEL: Record<FeedKind, string> = {
  all: "All",
  voice: "Voice",
  musical: "Musical",
  text: "Text",
  video: "Video",
};

const TABS: { id: TabId; label: string; auth: boolean }[] = [
  { id: "foryou", label: "For you", auth: false },
  { id: "popular", label: "Popular", auth: false },
  { id: "latest", label: "Latest", auth: false },
  { id: "active", label: "Conversations", auth: false },
  { id: "challenges", label: "Challenges", auth: false },
  { id: "following", label: "Following", auth: true },
  { id: "mine", label: "Yours", auth: true },
];

/** Posts in time order (Latest, Following, Yours, a profile, a topic): no ranking, newest first. */
export function PostList({
  scope,
  username,
  signedIn,
  empty,
  kind = "all",
  tag,
  community,
  moderator,
}: {
  scope: FeedScope;
  username?: string;
  signedIn: boolean;
  empty: { title: string; description: string };
  kind?: FeedKind;
  tag?: string;
  community?: string;
  moderator?: boolean;
}) {
  const [posts, setPosts] = useState<PostDto[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [more, setMore] = useState(false);

  const load = useCallback(
    async (cursor?: string | null) => {
      try {
        const page = await expressApi.feed(scope, {
          ...(username ? { username } : {}),
          ...(tag ? { tag } : {}),
          ...(community ? { community } : {}),
          kind,
          cursor,
        });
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
    [scope, username, kind, tag, community],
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
            <PostCard
              post={p}
              onChange={replace}
              onDeleted={remove}
              signedIn={signedIn}
              {...(moderator ? { moderator } : {})}
            />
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

/** Ranked feeds (For you, Popular). Each post says why it is here; nothing is hidden about the ranking. */
export function DiscoverList({
  mode,
  kind,
  signedIn,
}: {
  mode: "foryou" | "popular";
  kind: FeedKind;
  signedIn: boolean;
}) {
  const [items, setItems] = useState<DiscoverPage["items"]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [cold, setCold] = useState(false);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [more, setMore] = useState(false);

  const load = useCallback(
    async (cursor?: string | null) => {
      try {
        const page = await discoverApi.feed({ mode, kind, cursor });
        setItems((l) =>
          cursor
            ? [...l, ...page.items.filter((n) => !l.some((o) => o.post.id === n.post.id))]
            : page.items,
        );
        setNext(page.nextCursor);
        setCold(page.coldStart);
        setState("ready");
      } catch {
        setState("error");
      } finally {
        setMore(false);
      }
    },
    [mode, kind],
  );
  useEffect(() => {
    setState("loading");
    setItems([]);
    void load();
  }, [load]);
  const replace = useCallback(
    (p: PostDto) => setItems((l) => l.map((o) => (o.post.id === p.id ? { ...o, post: p } : o))),
    [],
  );
  const remove = useCallback(
    (id: string) => setItems((l) => l.filter((o) => o.post.id !== id)),
    [],
  );

  if (state === "loading") return <StatePanel kind="loading" title="Finding posts for you…" />;
  if (state === "error")
    return (
      <StatePanel
        kind="error"
        title="We couldn't load this feed"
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
  return (
    <>
      {cold && mode === "foryou" ? (
        <p className={styles.cold} role="note">
          {signedIn
            ? "We don't know your interests yet, so this is simply what's recent and lively. "
            : "This is what's recent and lively on VEYA. "}
          {signedIn ? (
            <Link href="/settings">Choose your interests</Link>
          ) : (
            <Link href="/register">Join to personalise it</Link>
          )}
        </p>
      ) : null}
      {items.length === 0 ? (
        <StatePanel
          kind="empty"
          title="Nothing new to discover right now"
          description="When people you haven't met share something, it will show up here. You can also look around in Explore."
        />
      ) : (
        <ul className={styles.list}>
          {items.map(({ post, reasons }) => (
            <li key={post.id}>
              <PostCard post={post} onChange={replace} onDeleted={remove} signedIn={signedIn} />
              {reasons.length > 0 ? (
                <p className={styles.why}>{reasons.map(reasonText).join(" · ")}</p>
              ) : null}
            </li>
          ))}
        </ul>
      )}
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
  const start = TABS.find((t) => t.id === initialTab && (signedIn || !t.auth))?.id ?? "foryou";
  const [tab, setTab] = useState<TabId>(start);
  const [kind, setKind] = useState<FeedKind>("all");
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
      <PromptCard />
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
      {tab !== "challenges" && tab !== "active" && tab !== "mine" ? (
        <div className={styles.chips} role="toolbar" aria-label="Kind of post">
          {(Object.keys(KIND_LABEL) as FeedKind[]).map((k) => (
            <button
              key={k}
              type="button"
              className={`${styles.tab} ${kind === k ? styles.tabOn : ""}`}
              aria-pressed={kind === k}
              onClick={() => setKind(k)}
            >
              {KIND_LABEL[k]}
            </button>
          ))}
        </div>
      ) : null}
      {tab === "mine" ? <Link href="/insights">See how your posts are doing</Link> : null}
      {tab === "foryou" || tab === "popular" ? (
        <DiscoverList key={`${tab}-${kind}`} mode={tab} kind={kind} signedIn={signedIn} />
      ) : (
        <PostList
          key={`${tab}-${kind}`}
          kind={kind}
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
      )}
    </div>
  );
}
