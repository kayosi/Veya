"use client";

import { useEffect, useState } from "react";

/** Reduce decoded samples to `count` normalised (0–1) peak heights. Pure, so it is unit-tested. */
export function computePeaks(samples: Float32Array, count: number): number[] {
  if (samples.length === 0 || count <= 0) return [];
  const size = Math.max(1, Math.floor(samples.length / count));
  const peaks: number[] = [];
  for (let i = 0; i < count; i++) {
    let max = 0;
    const start = i * size;
    const end = Math.min(samples.length, start + size);
    for (let j = start; j < end; j++) max = Math.max(max, Math.abs(samples[j] ?? 0));
    peaks.push(max);
  }
  const top = Math.max(...peaks, 1e-6);
  return peaks.map((p) => Math.max(0.08, p / top));
}

/** Real waveform of the real audio. Returns undefined while loading or if the browser can't decode it. */
export function usePeaks(url: string | undefined, count = 48): number[] | undefined {
  const [peaks, setPeaks] = useState<number[] | undefined>();
  useEffect(() => {
    if (!url) return;
    let cancelled = false;
    setPeaks(undefined);
    (async () => {
      try {
        const buf = await (await fetch(url)).arrayBuffer();
        const Ctx =
          window.AudioContext ??
          (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        const ctx = new Ctx();
        const decoded = await ctx.decodeAudioData(buf);
        void ctx.close();
        if (!cancelled) setPeaks(computePeaks(decoded.getChannelData(0), count));
      } catch {
        // No waveform is better than a fake one.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [url, count]);
  return peaks;
}
