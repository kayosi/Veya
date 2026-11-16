/** Where we are in a clip as 0–1. Versions can differ in length, so A/B switching keeps the relative place. */
export function relativePosition(currentTime: number, duration: number): number {
  if (!Number.isFinite(currentTime) || !Number.isFinite(duration) || duration <= 0) return 0;
  return Math.min(Math.max(currentTime / duration, 0), 1);
}

export function formatClock(seconds: number): string {
  const s = Math.max(0, Math.round(Number.isFinite(seconds) ? seconds : 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
