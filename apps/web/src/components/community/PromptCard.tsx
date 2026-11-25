"use client";

import type { PromptsDto } from "@veya/shared";
import Link from "next/link";
import { useEffect, useState } from "react";
import { promptsApi } from "@/lib/community-client";
import styles from "./community.module.css";

/**
 * Today's conversation prompt and this week's musical challenge. Same for everyone, no streaks,
 * nothing counts down at you: answering is entirely optional.
 */
export function PromptCard() {
  const [p, setP] = useState<PromptsDto | null>(null);
  useEffect(() => {
    let live = true;
    promptsApi
      .today()
      .then((r) => live && setP(r))
      .catch(() => undefined); // a missing prompt is not worth an error banner
    return () => {
      live = false;
    };
  }, []);
  if (!p) return null;
  const n = (x: number) =>
    x === 0 ? "Be the first to answer" : `${x} ${x === 1 ? "answer" : "answers"}`;
  return (
    <section className={styles.list} aria-label="Today on VEYA">
      <div className={styles.promptCard}>
        <span className={styles.kicker}>Today's conversation</span>
        <h2>{p.daily.text}</h2>
        <div className={styles.row}>
          <Link href="/express/new?prompt=daily">Answer</Link>
          <Link href={`/t/${p.daily.tag}`} className={styles.muted}>
            {n(p.daily.answers)}
          </Link>
        </div>
      </div>
      <div className={styles.promptCard}>
        <span className={styles.kicker}>This week's musical challenge</span>
        <h2>{p.weekly.text}</h2>
        <div className={styles.row}>
          <Link href="/express/new?prompt=weekly">Take part</Link>
          <Link href={`/t/${p.weekly.tag}`} className={styles.muted}>
            {n(p.weekly.answers)}
          </Link>
        </div>
      </div>
    </section>
  );
}
