import type { ReactNode } from "react";
import { cx } from "@/lib/cx";
import styles from "./Chip.module.css";

export interface ChipProps {
  children: ReactNode;
  tone?: "neutral" | "connection" | "expressive";
  /** When provided the chip is a toggle button (e.g. interest filters). */
  selected?: boolean;
  onToggle?: () => void;
}

export function Chip({ children, tone = "neutral", selected, onToggle }: ChipProps) {
  const cls = cx(styles.chip, styles[tone], selected && styles.selected);
  if (onToggle) {
    return (
      <button
        type="button"
        className={cx(cls, styles.interactive)}
        aria-pressed={!!selected}
        onClick={onToggle}
      >
        {children}
      </button>
    );
  }
  return <span className={cls}>{children}</span>;
}
