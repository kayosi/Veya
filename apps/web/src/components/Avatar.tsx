import { cx } from "@/lib/cx";
import styles from "./Avatar.module.css";

export interface AvatarProps {
  name: string;
  /** Image URL. Falls back to initials when absent. */
  src?: string | undefined;
  size?: "sm" | "md" | "lg";
  className?: string;
}

/** Up to two initials. Uses code points so non-Latin names (e.g. 小林, Ñandú) work. */
export function initialsOf(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "?";
  const first = Array.from(words[0] ?? "")[0] ?? "";
  const last = words.length > 1 ? (Array.from(words[words.length - 1] ?? "")[0] ?? "") : "";
  return (first + last).toLocaleUpperCase();
}

/** Stable colour per name, so a person keeps the same avatar colour everywhere. */
export function avatarColorIndex(name: string, buckets = 4): number {
  let h = 0;
  for (const ch of name) h = (h * 31 + (ch.codePointAt(0) ?? 0)) >>> 0;
  return h % buckets;
}

export function Avatar({ name, src, size = "md", className }: AvatarProps) {
  const idx = avatarColorIndex(name) + 1;
  return (
    <span
      className={cx(styles.avatar, styles[size], className)}
      style={{ background: `var(--avatar-${idx})` }}
      role="img"
      aria-label={name}
    >
      {src ? (
        // biome-ignore lint/performance/noImgElement: remote user photos; image pipeline is a later milestone
        <img src={src} alt="" className={styles.img} loading="lazy" />
      ) : (
        <span aria-hidden="true">{initialsOf(name)}</span>
      )}
    </span>
  );
}
