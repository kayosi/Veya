"use client";

import type { CreatorsPage, PostDto, SearchResult, TopicsDto } from "@veya/shared";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { useAuth } from "@/lib/auth";
import { discoverApi } from "@/lib/discover-client";
import { IdentityError, idApi, mediaSrc } from "@/lib/identity-client";
import { Avatar } from "../Avatar";
import { Button } from "../Button";
import { CommunityList } from "../community/CommunitiesPage";
import { PostCard } from "../express/PostCard";
import { StatePanel } from "../StatePanel";
import styles from "./discover.module.css";

type Type = "all" | "people" | "posts" | "tags";
const TYPES: { id: Type; label: string }[] = [
  { id: "all", label: "All" },
  { id: "people", label: "People" },
  { id: "tags", label: "Topics" },
  { id: "posts", label: "Posts" },
];
const REASON: Record<string, string> = {
  new_voice: "New voice",
  emerging: "Rising creator",
  musical: "Shares musical voice",
};

export function Explore() {
  const params = useSearchParams();
  const router = useRouter();
  const q = (params.get("q") ?? "").trim();
  const type = (TYPES.find((t) => t.id === params.get("type"))?.id ?? "all") as Type;
  const [draft, setDraft] = useState(q);
  useEffect(() => setDraft(q), [q]);

  const go = (nq: string, nt: Type = "all") => {
    const p = new URLSearchParams();
    if (nq) p.set("q", nq);
    if (nq && nt !== "all") p.set("type", nt);
    router.push(`/explore${p.size ? `?${p}` : ""}`);
  };

  return (
    <div className={styles.page}>
      <h1>Explore</h1>
      <form
        aria-label="Search"
        className={styles.search}
        onSubmit={(e) => {
          e.preventDefault();
          go(draft.trim());
        }}
      >
        <input
          type="search"
          className={styles.input}
          aria-label="Search people, topics and posts"
          placeholder="Search people, #topics and posts"
          value={draft}
          maxLength={80}
          onChange={(e) => setDraft(e.target.value)}
        />
        <Button type="submit" disabled={draft.trim().length < 2}>
          Search
        </Button>
      </form>
      {q.length >= 2 ? (
        <>
          <div className={styles.tabs} role="tablist" aria-label="Kind of result">
            {TYPES.map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={type === t.id}
                className={`${styles.tab} ${type === t.id ? styles.tabOn : ""}`}
                onClick={() => go(q, t.id)}
              >
                {t.label}
              </button>
            ))}
          </div>
          <Results key={`${q}|${type}`} q={q} type={type} onMore={(t) => go(q, t)} />
        </>
      ) : (
        <Browse />
      )}
    </div>
  );
}

function Results({ q, type, onMore }: { q: string; type: Type; onMore: (t: Type) => void }) {
  const { status } = useAuth();
  const [r, setR] = useState<SearchResult | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [busyMore, setBusyMore] = useState(false);

  const load = useCallback(
    async (offset = 0) => {
      try {
        const next = await discoverApi.search({ q, type, offset });
        setR((cur) =>
          offset && cur
            ? {
                ...next,
                people: [...cur.people, ...next.people],
                tags: [...cur.tags, ...next.tags],
                posts: [
                  ...cur.posts,
                  ...next.posts.filter((p) => !cur.posts.some((o) => o.id === p.id)),
                ],
              }
            : next,
        );
        setState("ready");
      } catch (e) {
        setState(e instanceof IdentityError ? "error" : "error");
      } finally {
        setBusyMore(false);
      }
    },
    [q, type],
  );
  useEffect(() => {
    if (status === "loading") return;
    setState("loading");
    void load();
  }, [load, status]);

  if (state === "loading") return <StatePanel kind="loading" title="Searching…" />;
  if (state === "error" || !r)
    return (
      <StatePanel
        kind="error"
        title="Search isn't working right now"
        description="Check your connection and try again."
        action={<Button onClick={() => void load()}>Try again</Button>}
      />
    );
  const nothing = r.people.length + r.tags.length + r.posts.length === 0;
  if (nothing)
    return (
      <StatePanel
        kind="empty"
        title={`Nothing found for “${q}”`}
        description="Try a different word, a username, or a #topic. Private posts and people who aren't discoverable never appear in search."
      />
    );
  const more = (t: Type, count: number) =>
    type === "all" && count > 0 ? (
      <button type="button" className={styles.more} onClick={() => onMore(t)}>
        See all
      </button>
    ) : null;
  return (
    <div className={styles.results}>
      {r.people.length > 0 ? (
        <section aria-label="People">
          <h2>People {more("people", r.people.length)}</h2>
          <ul className={styles.people}>
            {r.people.map((p) => (
              <li key={p.username}>
                <Link href={`/u/${p.username}`} className={styles.person}>
                  <Avatar name={p.displayName} src={mediaSrc(p.avatarUrl ?? undefined)} size="sm" />
                  <span>
                    {p.displayName} <span className={styles.muted}>@{p.username}</span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {r.tags.length > 0 ? (
        <section aria-label="Topics">
          <h2>Topics {more("tags", r.tags.length)}</h2>
          <TopicChips topics={r.tags} />
        </section>
      ) : null}
      {r.posts.length > 0 ? (
        <section aria-label="Posts">
          <h2>Posts {more("posts", r.posts.length)}</h2>
          <PostResults posts={r.posts} />
        </section>
      ) : null}
      {type !== "all" && r.hasMore ? (
        <Button
          variant="secondary"
          disabled={busyMore}
          onClick={() => {
            setBusyMore(true);
            void load(
              type === "people"
                ? r.people.length
                : type === "tags"
                  ? r.tags.length
                  : r.posts.length,
            );
          }}
        >
          {busyMore ? "Loading…" : "Show more"}
        </Button>
      ) : null}
    </div>
  );
}

function PostResults({ posts: initial }: { posts: PostDto[] }) {
  const { status } = useAuth();
  const [posts, setPosts] = useState(initial);
  useEffect(() => setPosts(initial), [initial]);
  return (
    <ul className={styles.list}>
      {posts.map((p) => (
        <li key={p.id}>
          <PostCard
            post={p}
            signedIn={status === "signedIn"}
            onChange={(n) => setPosts((l) => l.map((o) => (o.id === n.id ? n : o)))}
            onDeleted={(id) => setPosts((l) => l.filter((o) => o.id !== id))}
          />
        </li>
      ))}
    </ul>
  );
}

export function TopicChips({
  topics,
}: {
  topics: { tag: string; posts: number; people: number }[];
}) {
  return (
    <ul className={styles.chips}>
      {topics.map((t) => (
        <li key={t.tag}>
          <Link href={`/t/${encodeURIComponent(t.tag)}`} className={styles.chip}>
            #{t.tag}
            <span className={styles.muted}>
              {" "}
              {t.posts} {t.posts === 1 ? "post" : "posts"}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** What you see before searching: real topics and people, or an honest empty state. */
function Browse() {
  const { status } = useAuth();
  const [topics, setTopics] = useState<TopicsDto | null>(null);
  const [creators, setCreators] = useState<CreatorsPage | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [busy, setBusy] = useState<string | null>(null);
  const [followed, setFollowed] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    try {
      const [t, c] = await Promise.all([discoverApi.topics(), discoverApi.creators()]);
      setTopics(t);
      setCreators(c);
      setState("ready");
    } catch {
      setState("error");
    }
  }, []);
  useEffect(() => {
    if (status === "loading") return;
    void load();
  }, [load, status]);

  if (state === "loading") return <StatePanel kind="loading" title="Loading…" />;
  if (state === "error" || !topics || !creators)
    return (
      <StatePanel
        kind="error"
        title="We couldn't load Explore"
        description="Check your connection and try again."
        action={<Button onClick={() => void load()}>Try again</Button>}
      />
    );
  const active = topics.interests.filter((i) => i.posts > 0);
  return (
    <div className={styles.results}>
      <section aria-label="Communities">
        <h2>Communities</h2>
        <CommunityList
          scope="discover"
          empty={{
            title: "No communities yet",
            description: "Start a conversation space around something you care about.",
          }}
        />
        <Link href="/communities">All communities</Link>
      </section>
      <section aria-label="Ways to explore">
        <ul className={styles.chips}>
          <li>
            <Link className={styles.chip} href="/express?tab=latest&kind=musical">
              Musical voice
            </Link>
          </li>
          <li>
            <Link className={styles.chip} href="/express?tab=active">
              Conversations
            </Link>
          </li>
          <li>
            <Link className={styles.chip} href="/express?tab=challenges">
              Challenges
            </Link>
          </li>
          <li>
            <Link className={styles.chip} href="/meet">
              People to talk to
            </Link>
          </li>
        </ul>
      </section>
      <section aria-label="Trending topics">
        <h2>Trending topics</h2>
        {topics.trending.length > 0 ? (
          <TopicChips topics={topics.trending} />
        ) : (
          <p className={styles.muted}>
            No topic has been used by several people this week yet. Add a #topic to something you
            share and it can start one.
          </p>
        )}
      </section>
      {active.length > 0 ? (
        <section aria-label="Interests">
          <h2>Interests with posts</h2>
          <ul className={styles.chips}>
            {active.map((i) => (
              <li key={i.slug}>
                <Link href={`/t/${i.slug.replace(/-/g, "")}`} className={styles.chip}>
                  {i.label}
                  <span className={styles.muted}> {i.posts}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <section aria-label="New voices">
        <h2>New voices and rising creators</h2>
        {creators.items.length === 0 ? (
          <p className={styles.muted}>
            When someone new shares a post, they will show up here so you can say hello.
          </p>
        ) : (
          <ul className={styles.people}>
            {creators.items.map((c) => (
              <li key={c.person.username} className={styles.creator}>
                <Link href={`/u/${c.person.username}`} className={styles.person}>
                  <Avatar
                    name={c.person.displayName}
                    src={mediaSrc(c.person.avatarUrl ?? undefined)}
                    size="sm"
                  />
                  <span>
                    {c.person.displayName}{" "}
                    <span className={styles.muted}>@{c.person.username}</span>
                    <br />
                    <span className={styles.muted}>
                      {c.reasons.map((r) => REASON[r]).join(" · ")}
                    </span>
                  </span>
                </Link>
                {status === "signedIn" ? (
                  <Button
                    variant="secondary"
                    loading={busy === c.person.username}
                    disabled={Boolean(followed[c.person.username])}
                    onClick={() => {
                      setBusy(c.person.username);
                      idApi
                        .follow(c.person.username)
                        .then((r) => setFollowed((f) => ({ ...f, [c.person.username]: r.status })))
                        .catch(() => undefined)
                        .finally(() => setBusy(null));
                    }}
                  >
                    {followed[c.person.username] === "requested"
                      ? "Requested"
                      : followed[c.person.username]
                        ? "Following"
                        : "Follow"}
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
