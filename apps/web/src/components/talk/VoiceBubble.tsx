"use client";

import type { MessageDto } from "@veya/shared";
import { mediaSrc } from "@/lib/identity-client";
import styles from "./talk.module.css";

/** A voice message. The label says what it is: natural voice, or musical voice from the studio. */
export function VoiceBubble({ voice }: { voice: NonNullable<MessageDto["voice"]> }) {
  const musical = voice.kind === "musical";
  return (
    <div>
      <div className={styles.row}>
        <span className={`${styles.tag} ${musical ? styles.tagMusical : ""}`}>
          {musical ? "Musical voice" : "Natural voice"}
        </span>
        <span className={styles.muted}>{voice.seconds}s</span>
      </div>
      {/* biome-ignore lint/a11y/useMediaCaption: user-recorded voice; transcripts are a later milestone */}
      <audio controls preload="none" className={styles.audio} src={mediaSrc(voice.url)} />
    </div>
  );
}
