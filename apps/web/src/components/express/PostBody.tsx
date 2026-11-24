import { extractTags } from "@veya/shared";
import Link from "next/link";
import styles from "./express.module.css";

const TAG = /(?<![\p{L}\p{N}_&])#([\p{L}\p{N}_]{2,40})/gu;

/** Post text with hashtags as links to that topic. Everything else stays plain text (never HTML). */
export function PostBody({ text }: { text: string }) {
  const parts: (string | { tag: string; raw: string })[] = [];
  let last = 0;
  const valid = new Set(extractTags(text));
  for (const m of text.matchAll(TAG)) {
    const tag = (m[1] as string).normalize("NFKC").toLowerCase();
    if (!valid.has(tag)) continue;
    const at = m.index ?? 0;
    if (at > last) parts.push(text.slice(last, at));
    parts.push({ tag, raw: m[0] });
    last = at + m[0].length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return (
    <p className={styles.body}>
      {parts.map((p, i) =>
        typeof p === "string" ? (
          p
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: parts are positional and never reordered
          <Link key={i} href={`/t/${encodeURIComponent(p.tag)}`} className={styles.hashtag}>
            {p.raw}
          </Link>
        ),
      )}
    </p>
  );
}
