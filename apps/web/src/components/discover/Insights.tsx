"use client";

import type { InsightsDto } from "@veya/shared";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { discoverApi } from "@/lib/discover-client";
import { Button } from "../Button";
import { RequireAuth } from "../identity/RequireAuth";
import { StatePanel } from "../StatePanel";
import styles from "./discover.module.css";

const pct = (n: number | null) => (n === null ? "—" : `${Math.round(n * 100)}%`);

/** What happened to your own posts. Counts only: VEYA does not record who listened. */
export function Insights() {
  const [data, setData] = useState<InsightsDto | null>(null);
  const [days, setDays] = useState(28);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const load = useCallback(async () => {
    setState("loading");
    try {
      setData(await discoverApi.insights(days));
      setState("ready");
    } catch {
      setState("error");
    }
  }, [days]);
  useEffect(() => void load(), [load]);

  if (state === "loading") return <StatePanel kind="loading" title="Loading your insights…" />;
  if (state === "error" || !data)
    return (
      <StatePanel
        kind="error"
        title="We couldn't load your insights"
        description="Check your connection and try again."
        action={<Button onClick={() => void load()}>Try again</Button>}
      />
    );
  return (
    <div className={styles.page}>
      <h1>Your insights</h1>
      <p className={styles.muted}>
        Counts only, for your own posts. VEYA does not record who viewed or listened. People can opt
        out of being counted, so real numbers may be a little higher.
      </p>
      <div className={styles.tabs} role="toolbar" aria-label="Period">
        {[7, 28, 90].map((d) => (
          <button
            key={d}
            type="button"
            aria-pressed={days === d}
            className={`${styles.tab} ${days === d ? styles.tabOn : ""}`}
            onClick={() => setDays(d)}
          >
            {d} days
          </button>
        ))}
      </div>
      <div className={styles.stats}>
        <div className={styles.stat}>
          <strong>{data.profileVisits}</strong>
          profile visits
        </div>
        <div className={styles.stat}>
          <strong>{data.activeDays}</strong>
          days you were here
        </div>
        <div className={styles.stat}>
          <strong>{data.posts.length}</strong>
          posts shared
        </div>
      </div>
      {data.posts.length === 0 ? (
        <StatePanel
          kind="empty"
          title="No posts in this period"
          description="Share something and its numbers will appear here."
          action={<Link href="/express/new">Share something</Link>}
        />
      ) : (
        <div className={styles.scroll}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th scope="col">Post</th>
                <th scope="col" className={styles.num}>
                  Seen
                </th>
                <th scope="col" className={styles.num}>
                  Played
                </th>
                <th scope="col" className={styles.num}>
                  Listened to the end
                </th>
                <th scope="col" className={styles.num}>
                  Replies
                </th>
                <th scope="col" className={styles.num}>
                  Reactions
                </th>
                <th scope="col" className={styles.num}>
                  Shared
                </th>
              </tr>
            </thead>
            <tbody>
              {data.posts.map((p) => (
                <tr key={p.postId}>
                  <th scope="row">
                    <Link href={`/p/${p.postId}`}>
                      {p.kind === "voice"
                        ? p.voiceKind === "musical"
                          ? "Musical voice"
                          : "Voice"
                        : p.kind === "video"
                          ? "Video"
                          : "Text"}{" "}
                      · {new Date(p.publishedAt).toLocaleDateString()}
                    </Link>
                  </th>
                  <td className={styles.num}>{p.impressions}</td>
                  <td className={styles.num}>{p.kind === "text" ? "—" : p.plays}</td>
                  <td className={styles.num}>{p.kind === "text" ? "—" : pct(p.completionRate)}</td>
                  <td className={styles.num}>{p.replies}</td>
                  <td className={styles.num}>{p.reactions}</td>
                  <td className={styles.num}>{p.reposts}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export function InsightsPage() {
  return <RequireAuth>{() => <Insights />}</RequireAuth>;
}
