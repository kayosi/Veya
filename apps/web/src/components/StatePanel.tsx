import type { ReactNode } from "react";
import { cx } from "@/lib/cx";
import { AlertIcon, CheckIcon, SparkIcon } from "./Icons";
import styles from "./StatePanel.module.css";

export type StateKind = "loading" | "empty" | "error" | "success";

export interface StatePanelProps {
  kind: StateKind;
  title: string;
  description?: string;
  /** Typically a Button (retry, create, invite). */
  action?: ReactNode;
  compact?: boolean;
}

/**
 * One component for the four states every screen must handle: loading, empty, error, success.
 * Errors are announced assertively; the rest politely.
 */
export function StatePanel({ kind, title, description, action, compact }: StatePanelProps) {
  const Glyph = kind === "error" ? AlertIcon : kind === "success" ? CheckIcon : SparkIcon;
  return (
    <div
      className={cx(styles.panel, styles[kind], compact && styles.compact)}
      role={kind === "error" ? "alert" : "status"}
      aria-live={kind === "error" ? "assertive" : "polite"}
      aria-busy={kind === "loading" || undefined}
    >
      <span className={styles.glyph} aria-hidden="true">
        {kind === "loading" ? <span className={styles.spinner} /> : <Glyph />}
      </span>
      <h3 className={styles.title}>{title}</h3>
      {description ? <p className={styles.description}>{description}</p> : null}
      {action ? <div className={styles.action}>{action}</div> : null}
    </div>
  );
}
