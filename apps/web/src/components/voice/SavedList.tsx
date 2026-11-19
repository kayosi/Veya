"use client";

import { audioUrl, type SavedItem } from "@/lib/voice-client";
import { Button } from "../Button";
import styles from "./SavedList.module.css";

const LABEL: Record<string, string> = {
  natural: "Natural",
  melodic: "Melodic",
  rhythmic: "Rhythmic",
  harmonized: "Harmonized",
};

export function SavedList({
  items,
  onDelete,
  onUseAsIntro,
}: {
  items: SavedItem[];
  onDelete: (id: string) => void;
  /** Provided only when signed in. */
  onUseAsIntro?: (id: string) => void;
}) {
  if (items.length === 0) return null;
  return (
    <section aria-labelledby="saved-title" className={styles.section}>
      <h2 id="saved-title">Kept on this device</h2>
      <ul className={styles.list}>
        {items.map((item) => (
          <li key={item.id} className={styles.item}>
            <div className={styles.meta}>
              <strong>{LABEL[item.mode] ?? item.mode}</strong>
              {item.seconds ? <span>{Math.round(item.seconds)}s</span> : null}
            </div>
            {/* biome-ignore lint/a11y/useMediaCaption: user-recorded voice; transcripts are a later milestone */}
            <audio controls preload="none" className={styles.audio}>
              <source src={audioUrl(item.audio.m4a)} type="audio/mp4" />
              <source src={audioUrl(item.audio.mp3)} type="audio/mpeg" />
            </audio>
            {onUseAsIntro ? (
              <Button variant="secondary" onClick={() => onUseAsIntro(item.id)}>
                Use as my voice introduction
              </Button>
            ) : null}
            <Button
              variant="ghost"
              onClick={() => onDelete(item.id)}
              aria-label={`Delete ${LABEL[item.mode] ?? item.mode} message`}
            >
              Delete
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}
