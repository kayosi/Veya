"use client";

import type { CommunityCard } from "@veya/shared";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { useAuth } from "@/lib/auth";
import { communityApi } from "@/lib/community-client";
import { Button, ButtonLink } from "../Button";
import { StatePanel } from "../StatePanel";
import styles from "./community.module.css";

export function CommunityCardView({ c }: { c: CommunityCard }) {
  return (
    <li>
      <Link href={`/c/${c.slug}`} className={styles.card}>
        <h2>{c.name}</h2>
        <span className={styles.muted}>
          {c.kind === "space" ? "Conversation space" : "Community"} ·{" "}
          {c.access === "private" ? "Private" : "Public"} · {c.memberCount}{" "}
          {c.memberCount === 1 ? "member" : "members"}
          {c.me.status === "pending" ? " · Request sent" : ""}
          {c.me.status === "invited" ? " · You're invited" : ""}
        </span>
        {c.description ? <span>{c.description}</span> : null}
        {c.topics.length > 0 ? (
          <span className={styles.row}>
            {c.topics.map((t) => (
              <span key={t} className={styles.tag}>
                {t}
              </span>
            ))}
          </span>
        ) : null}
      </Link>
    </li>
  );
}

/** A paged list of communities. Used by the Communities page and by Explore. */
export function CommunityList({
  scope,
  q,
  empty,
}: {
  scope: "mine" | "discover";
  q?: string;
  empty: { title: string; description: string };
}) {
  const [items, setItems] = useState<CommunityCard[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [more, setMore] = useState(false);
  const load = useCallback(
    async (cursor?: string | null) => {
      try {
        const page = await communityApi.list({ scope, ...(q ? { q } : {}), cursor });
        setItems((cur) =>
          cursor
            ? [...cur, ...page.items.filter((n) => !cur.some((o) => o.slug === n.slug))]
            : page.items,
        );
        setNext(page.nextCursor);
        setState("ready");
      } catch {
        setState("error");
      } finally {
        setMore(false);
      }
    },
    [scope, q],
  );
  useEffect(() => {
    setState("loading");
    void load();
  }, [load]);

  if (state === "loading") return <StatePanel kind="loading" title="Loading…" />;
  if (state === "error")
    return (
      <StatePanel
        kind="error"
        title="We couldn't load communities"
        description="Check your connection and try again."
        action={<Button onClick={() => void load()}>Try again</Button>}
      />
    );
  if (items.length === 0)
    return <StatePanel kind="empty" title={empty.title} description={empty.description} />;
  return (
    <>
      <ul className={styles.list}>
        {items.map((c) => (
          <CommunityCardView key={c.slug} c={c} />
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

export function CommunitiesPage() {
  const { status } = useAuth();
  const signedIn = status === "signedIn";
  const [tab, setTab] = useState<"discover" | "mine">("discover");
  const [draft, setDraft] = useState("");
  const [q, setQ] = useState("");
  useEffect(() => {
    if (signedIn) setTab("mine");
  }, [signedIn]);
  return (
    <div className={styles.page}>
      <div className={styles.head}>
        <h1>Communities</h1>
        {signedIn ? <ButtonLink href="/communities/new">Create</ButtonLink> : null}
      </div>
      <p className={styles.muted}>
        Small groups around a topic, language or interest. Join a conversation space or start your
        own.
      </p>
      <div className={styles.tabs} role="toolbar" aria-label="Show">
        {(signedIn ? (["mine", "discover"] as const) : (["discover"] as const)).map((t) => (
          <button
            key={t}
            type="button"
            aria-pressed={tab === t}
            className={`${styles.tab} ${tab === t ? styles.tabOn : ""}`}
            onClick={() => setTab(t)}
          >
            {t === "mine" ? "Yours" : "Discover"}
          </button>
        ))}
      </div>
      {tab === "discover" ? (
        <form
          className={styles.row}
          aria-label="Search"
          onSubmit={(e) => {
            e.preventDefault();
            setQ(draft.trim());
          }}
        >
          <input
            className={styles.field}
            style={{ flex: 1 }}
            type="search"
            aria-label="Search communities"
            placeholder="Search communities"
            value={draft}
            maxLength={80}
            onChange={(e) => setDraft(e.target.value)}
          />
          <Button type="submit" variant="secondary">
            Search
          </Button>
        </form>
      ) : null}
      <CommunityList
        key={`${tab}:${q}`}
        scope={tab}
        q={q}
        empty={
          tab === "mine"
            ? {
                title: "You haven't joined any yet",
                description: "Discover a community or create a conversation space.",
              }
            : {
                title: "Nothing found",
                description: "Try a different search, or create it yourself.",
              }
        }
      />
    </div>
  );
}
