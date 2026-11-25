import { extractMentions, extractTags } from "@veya/shared";
import Link from "next/link";
import styles from "./express.module.css";

const MENTION = /(?<![\p{L}\p{N}_@.])@([a-z][a-z0-9_]{2,29})(?![\p{L}\p{N}_@])/giu;

const TAG = /(?<![\p{L}\p{N}_&])#([\p{L}\p{N}_]{2,40})/gu;

/** Post text with hashtags as links to that topic. Everything else stays plain text (never HTML). */
export function PostBody({ text }: { text: string }) {
  const parts: (string | { tag: string; raw: string } | { user: string; raw: string })[] = [];
  let last = 0;
  const valid = new Set(extractTags(text));
  const people = new Set(extractMentions(text));
  const found: { at: number; raw: string; tag?: string; user?: string }[] = [];
  for (const m of text.matchAll(TAG)) {
    const tag = (m[1] as string).normalize("NFKC").toLowerCase();
    if (valid.has(tag)) found.push({ at: m.index ?? 0, raw: m[0], tag });
  }
  for (const m of text.matchAll(MENTION)) {
    const user = (m[1] as string).toLowerCase();
    if (people.has(user)) found.push({ at: m.index ?? 0, raw: m[0], user });
  }
  found.sort((a, b) => a.at - b.at);
  for (const f of found) {
    if (f.at < last) continue;
    if (f.at > last) parts.push(text.slice(last, f.at));
    parts.push(f.tag ? { tag: f.tag, raw: f.raw } : { user: f.user as string, raw: f.raw });
    last = f.at + f.raw.length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return (
    <p className={styles.body}>
      {parts.map((p, i) =>
        typeof p === "string" ? (
          p
        ) : "user" in p ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: parts are positional and never reordered
          <Link key={i} href={`/u/${encodeURIComponent(p.user)}`} className={styles.hashtag}>
            {p.raw}
          </Link>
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
