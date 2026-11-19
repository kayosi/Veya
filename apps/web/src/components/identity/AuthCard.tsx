"use client";

import { type ReactNode, useEffect, useRef } from "react";
import { cx } from "@/lib/cx";
import styles from "./identity.module.css";

/** Shared frame for account screens. Moves focus to the heading on mount so screen readers announce the screen. */
export function AuthCard({
  eyebrow,
  title,
  lead,
  wide,
  children,
}: {
  eyebrow?: string;
  title: string;
  lead?: ReactNode;
  wide?: boolean;
  children: ReactNode;
}) {
  const ref = useRef<HTMLHeadingElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: refocus when the screen's title changes
  useEffect(() => ref.current?.focus(), [title]);
  return (
    <section className={cx(styles.card, wide && styles.wide)} aria-labelledby="auth-title">
      <header className={styles.head}>
        {eyebrow ? <p className={styles.eyebrow}>{eyebrow}</p> : null}
        <h1 id="auth-title" ref={ref} tabIndex={-1} className={styles.title}>
          {title}
        </h1>
        {lead ? <p className={styles.lead}>{lead}</p> : null}
      </header>
      {children}
    </section>
  );
}
