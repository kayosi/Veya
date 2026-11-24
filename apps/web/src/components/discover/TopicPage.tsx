"use client";

import type { FeedKind } from "@veya/shared";
import Link from "next/link";
import { useState } from "react";
import { useAuth } from "@/lib/auth";
import expressStyles from "../express/express.module.css";
import { PostList } from "../express/FeedPage";
import styles from "./discover.module.css";

const KINDS: [FeedKind, string][] = [
  ["all", "All"],
  ["voice", "Voice"],
  ["musical", "Musical"],
  ["text", "Text"],
  ["video", "Video"],
];

/** Everything public with a hashtag, newest first. */
export function TopicPage({ tag }: { tag: string }) {
  const { status } = useAuth();
  const [kind, setKind] = useState<FeedKind>("all");
  return (
    <div className={styles.page}>
      <h1>#{tag}</h1>
      <Link href="/explore">Back to Explore</Link>
      <div className={expressStyles.chips} role="toolbar" aria-label="Kind of post">
        {KINDS.map(([k, label]) => (
          <button
            key={k}
            type="button"
            aria-pressed={kind === k}
            className={`${expressStyles.tab} ${kind === k ? expressStyles.tabOn : ""}`}
            onClick={() => setKind(k)}
          >
            {label}
          </button>
        ))}
      </div>
      <PostList
        key={kind}
        scope="latest"
        tag={tag}
        kind={kind}
        signedIn={status === "signedIn"}
        empty={{
          title: `Nothing tagged #${tag} yet`,
          description: "Add the hashtag to something you share and it will appear here.",
        }}
      />
    </div>
  );
}
