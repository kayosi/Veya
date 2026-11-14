import { brand } from "./colors";

/**
 * The V Connection — VEYA's symbol.
 * Two voices (two strokes) arriving from different heights and meeting at one point to form a V.
 * The gentle S-curves echo the movement of speech without literal waveforms, mics or notes.
 * The left stroke is longer than the right: two people, not a mirror image.
 *
 * Geometry is in a 64×64 box. Stroke width 10, round caps.
 */
export const SYMBOL = {
  viewBox: "0 0 64 64",
  strokeWidth: 10,
  left: "M13 11 C21 23 25 38 32 52",
  right: "M51 19 C43 30 39 41 32 52",
} as const;

/**
 * Custom geometric wordmark: VEYA drawn as strokes (no font dependency), 6px stroke,
 * round caps/joins, 32px tall, letters on a 40px pitch.
 */
export const WORDMARK = {
  viewBox: "0 0 152 32",
  width: 152,
  height: 32,
  strokeWidth: 6,
} as const;

const PITCH = 40;
const letters = {
  V: "M3 3 L16 29 L29 3",
  E: "M27 3 H6 V29 H27 M6 16 H24",
  Y: "M3 3 L16 17 L29 3 M16 17 V29",
  A: "M3 29 L16 3 L29 29 M9 20 H23",
} as const;

function shift(path: string, dx: number): string {
  // Only absolute commands with explicit coordinate pairs / H / V are used above.
  return path.replace(/([MLHV])\s*([\d.\s-]+)/g, (_m, cmd: string, rest: string) => {
    const nums = rest.trim().split(/\s+/).map(Number);
    if (cmd === "V") return `V${nums.join(" ")}`;
    if (cmd === "H") return `H${nums.map((n) => n + dx).join(" ")}`;
    const out = nums.map((n, i) => (i % 2 === 0 ? n + dx : n));
    return `${cmd}${out.join(" ")}`;
  });
}

export const WORDMARK_PATH = (["V", "E", "Y", "A"] as const)
  .map((l, i) => shift(letters[l], i * PITCH))
  .join(" ");

export interface SymbolColors {
  left: string;
  right: string;
}

export const symbolPalettes = {
  color: { left: brand.electricViolet, right: brand.livingCoral },
  monoDark: { left: brand.midnightIndigo, right: brand.midnightIndigo },
  monoLight: { left: brand.white, right: brand.white },
} as const satisfies Record<string, SymbolColors>;

function symbolInner(c: SymbolColors): string {
  const common = `fill="none" stroke-width="${SYMBOL.strokeWidth}" stroke-linecap="round" stroke-linejoin="round"`;
  return `<path d="${SYMBOL.left}" stroke="${c.left}" ${common}/><path d="${SYMBOL.right}" stroke="${c.right}" ${common}/>`;
}

const XMLNS = 'xmlns="http://www.w3.org/2000/svg"';

export function symbolSvg(colors: SymbolColors, title = "VEYA"): string {
  return `<svg ${XMLNS} viewBox="${SYMBOL.viewBox}" role="img" aria-label="${title}"><title>${title}</title>${symbolInner(colors)}</svg>\n`;
}

export function wordmarkSvg(color: string, title = "VEYA"): string {
  return `<svg ${XMLNS} viewBox="${WORDMARK.viewBox}" role="img" aria-label="${title}"><title>${title}</title><path d="${WORDMARK_PATH}" fill="none" stroke="${color}" stroke-width="${WORDMARK.strokeWidth}" stroke-linecap="round" stroke-linejoin="round"/></svg>\n`;
}

/** Horizontal lockup: symbol on the left, wordmark on the right. */
export function lockupSvg(symbol: SymbolColors, wordmarkColor: string, title = "VEYA"): string {
  const h = 48;
  const s = h / 64; // symbol scale
  const symW = 64 * s;
  const gap = 14;
  const wmScale = 24 / 32; // wordmark height 24
  const wmW = WORDMARK.width * wmScale;
  const wmY = (h - 24) / 2;
  const total = symW + gap + wmW;
  return `<svg ${XMLNS} viewBox="0 0 ${total} ${h}" role="img" aria-label="${title}"><title>${title}</title><g transform="scale(${s})">${symbolInner(symbol)}</g><g transform="translate(${symW + gap} ${wmY}) scale(${wmScale})"><path d="${WORDMARK_PATH}" fill="none" stroke="${wordmarkColor}" stroke-width="${WORDMARK.strokeWidth}" stroke-linecap="round" stroke-linejoin="round"/></g></svg>\n`;
}

/**
 * App icon: full-bleed Midnight Indigo square (the OS applies its own corner mask),
 * symbol centred inside the platform safe zone (~60% of the canvas).
 * The tagline is intentionally absent.
 */
export function appIconSvg(size = 1024): string {
  const scale = 0.6;
  const inner = 64 * scale;
  const off = (64 - inner) / 2;
  return `<svg ${XMLNS} viewBox="0 0 64 64" width="${size}" height="${size}" role="img" aria-label="VEYA"><title>VEYA</title><rect width="64" height="64" fill="${brand.midnightIndigo}"/><g transform="translate(${off} ${off}) scale(${scale})">${symbolInner(symbolPalettes.color)}</g></svg>\n`;
}
