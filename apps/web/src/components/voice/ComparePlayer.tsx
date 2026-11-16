"use client";

import { useEffect, useRef, useState } from "react";
import { usePeaks } from "@/lib/audio-peaks";
import { formatClock, relativePosition } from "@/lib/compare";
import { audioUrl } from "@/lib/voice-client";
import { Button } from "../Button";
import { PlayIcon } from "../Icons";
import { Waveform } from "../Waveform";
import styles from "./ComparePlayer.module.css";

export interface Variant {
  id: string;
  label: string;
  sources: { mp3: string; m4a: string };
  kind: "natural" | "musical";
}

/**
 * Plays one version at a time and lets you flip between them without losing your place.
 * Both versions are loudness-matched by the engine, so differences you hear are the music, not the volume.
 */
export function ComparePlayer({
  variants,
  activeId,
  onActiveChange,
}: {
  variants: Variant[];
  activeId: string;
  onActiveChange: (id: string) => void;
}) {
  const audioRef = useRef<HTMLAudioElement>(null);
  const pending = useRef<{ ratio: number; play: boolean } | null>(null);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const active = variants.find((v) => v.id === activeId) ?? variants[0];
  const peaks = usePeaks(active ? audioUrl(active.sources.mp3) : undefined);

  // When the active version changes, reload the audio and restore the (mapped) position.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reload only when the version changes
  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    el.load();
    const restore = () => {
      const p = pending.current;
      pending.current = null;
      setDuration(el.duration || 0);
      if (p) {
        el.currentTime = Math.min(
          p.ratio * (el.duration || 0),
          Math.max(0, (el.duration || 0) - 0.05),
        );
        if (p.play) void el.play().catch(() => setPlaying(false));
      }
    };
    el.addEventListener("loadedmetadata", restore, { once: true });
    return () => el.removeEventListener("loadedmetadata", restore);
  }, [active?.id, active?.sources.mp3]);

  function switchTo(id: string) {
    const el = audioRef.current;
    if (!el || id === activeId || !variants.some((v) => v.id === id)) return;
    // Versions can differ in length (rhythmic re-times speech), so keep the same *relative* position.
    pending.current = { ratio: relativePosition(el.currentTime, el.duration), play: !el.paused };
    onActiveChange(id);
  }

  if (!active) return null;
  const progress = duration > 0 ? time / duration : 0;

  function toggle() {
    const el = audioRef.current;
    if (!el) return;
    if (el.paused) void el.play().catch(() => setPlaying(false));
    else el.pause();
  }

  return (
    <div className={styles.player}>
      {/* biome-ignore lint/a11y/useMediaCaption: user-recorded voice; transcripts are a later milestone */}
      <audio
        ref={audioRef}
        preload="auto"
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => setPlaying(false)}
        onTimeUpdate={(e) => setTime(e.currentTarget.currentTime)}
        onLoadedMetadata={(e) => setDuration(e.currentTarget.duration || 0)}
      >
        <source src={audioUrl(active.sources.m4a)} type="audio/mp4" />
        <source src={audioUrl(active.sources.mp3)} type="audio/mpeg" />
      </audio>

      {variants.length > 1 ? (
        <fieldset className={styles.switch}>
          <legend className={styles.legend}>Which version to hear</legend>
          {variants.map((v) => (
            <label key={v.id} className={styles.option}>
              <input
                type="radio"
                name="version"
                checked={v.id === activeId}
                onChange={() => switchTo(v.id)}
                className={styles.radio}
              />
              <span className={styles.optionFace}>{v.label}</span>
            </label>
          ))}
        </fieldset>
      ) : null}

      <div className={styles.row}>
        <Button
          variant="primary"
          aria-label={playing ? `Pause ${active.label}` : `Play ${active.label}`}
          onClick={toggle}
          className={styles.playButton}
        >
          {playing ? <span aria-hidden="true">❚❚</span> : <PlayIcon width={20} height={20} />}
        </Button>
        <div className={styles.wave}>
          <Waveform
            kind={active.kind}
            heights={peaks}
            seed={active.id}
            progress={progress}
            durationSeconds={duration || undefined}
          />
          <input
            type="range"
            className={styles.scrub}
            min={0}
            max={duration || 1}
            step={0.01}
            value={Math.min(time, duration || 1)}
            aria-label="Playback position"
            aria-valuetext={`${formatClock(time)} of ${formatClock(duration)}`}
            onChange={(e) => {
              const el = audioRef.current;
              if (el) el.currentTime = Number(e.target.value);
            }}
          />
        </div>
        <span className={styles.clock} aria-hidden="true">
          {formatClock(time)} / {formatClock(duration)}
        </span>
      </div>
    </div>
  );
}
