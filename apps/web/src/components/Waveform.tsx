import { cx } from "@/lib/cx";
import styles from "./Waveform.module.css";

export interface WaveformProps {
  /** natural = the person's own voice. musical = musical-voice treatment. */
  kind: "natural" | "musical";
  /** Seed for the placeholder shape, so the same message always looks the same. Ignored when `heights` is given. */
  seed?: string;
  /** Real, normalised (0–1) amplitude peaks of an actual recording. */
  heights?: number[] | undefined;
  bars?: number;
  /** 0–1 playback progress. Presentational only: this component does not play audio. */
  progress?: number;
  durationSeconds?: number;
  className?: string;
}

/** Small deterministic PRNG (mulberry32) seeded from a string. */
function rng(seed: string): () => number {
  let h = 1779033703 ^ seed.length;
  for (let i = 0; i < seed.length; i++) {
    h = Math.imul(h ^ seed.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  let a = h >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Smooth, speech-like amplitude envelope in [0.15, 1]. */
export function waveformHeights(seed: string, bars: number): number[] {
  const rand = rng(seed);
  let level = 0.5;
  return Array.from({ length: bars }, (_, i) => {
    level = level * 0.55 + rand() * 0.45;
    const edge = Math.min(1, (i + 1) / 4, (bars - i) / 4); // fade in/out at the ends
    return Math.max(0.15, Math.min(1, level * 1.25 * (0.55 + 0.45 * edge)));
  });
}

export function formatDuration(totalSeconds: number): string {
  const s = Math.max(0, Math.round(totalSeconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

const BAR_W = 3;
const GAP = 2.5;
const H = 40;

export function Waveform({
  kind,
  seed = "veya",
  heights: given,
  bars: barCount = 40,
  progress = 0,
  durationSeconds,
  className,
}: WaveformProps) {
  const heights = given && given.length > 0 ? given : waveformHeights(seed, barCount);
  const bars = heights.length;
  const width = bars * (BAR_W + GAP) - GAP;
  const played = Math.round(Math.max(0, Math.min(1, progress)) * bars);
  const label = [
    kind === "musical" ? "Musical voice message" : "Voice message",
    durationSeconds != null ? formatDuration(durationSeconds) : null,
  ]
    .filter(Boolean)
    .join(", ");

  // Musical voice adds a melodic contour line over the bars: a visible but restrained cue.
  const contour =
    kind === "musical"
      ? heights
          .map((h, i) => {
            const x = i * (BAR_W + GAP) + BAR_W / 2;
            const y =
              H / 2 - (Math.sin(i / 3.2 + (heights[0] ?? 0) * 6) * 0.5 + 0.1) * h * (H / 2 - 4);
            return `${i === 0 ? "M" : "L"}${x.toFixed(1)} ${y.toFixed(1)}`;
          })
          .join(" ")
      : null;

  return (
    <svg
      className={cx(styles.waveform, styles[kind], className)}
      viewBox={`0 0 ${width} ${H}`}
      preserveAspectRatio="none"
      role="img"
      aria-label={label}
    >
      {heights.map((h, i) => {
        const bh = Math.max(4, h * H);
        return (
          <rect
            // biome-ignore lint/suspicious/noArrayIndexKey: fixed-length decorative bars
            key={i}
            x={i * (BAR_W + GAP)}
            y={(H - bh) / 2}
            width={BAR_W}
            height={bh}
            rx={BAR_W / 2}
            className={i < played ? styles.played : styles.unplayed}
          />
        );
      })}
      {contour ? <path d={contour} className={styles.contour} fill="none" /> : null}
    </svg>
  );
}
