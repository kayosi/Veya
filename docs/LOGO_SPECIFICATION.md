# Logo specification

Source of truth: `packages/design-tokens/src/logo.ts`. Files are generated, never hand-edited:
`pnpm brand:build` writes the full set to `brand/` and the web set to `apps/web/public/brand/`.

## 1. Concept — "V Connection"

Two strokes arrive from **different heights** and meet at one point to form a **V**. The left stroke is
longer than the right: two people, not a mirror image. The gentle S-curves echo the movement of speech
without literal sound waves.

It deliberately avoids microphones, headphones, musical notes, equalizer bars, speech bubbles and gradients.

## 2. Symbol geometry

Coordinate box `0 0 64 64`. Round caps and joins. Stroke width **10**, no fill.

| Part | Path | Colour (full colour) |
| --- | --- | --- |
| Left stroke | `M13 11 C21 23 25 38 32 52` | Electric Violet `#7465F5` |
| Right stroke | `M51 19 C43 30 39 41 32 52` | Living Coral `#FF758F` |

Both strokes end at the shared point `(32, 52)`. The right stroke is painted second, so coral overlaps violet
at the vertex.

## 3. Wordmark geometry

Custom geometric **VEYA**, drawn as strokes (no font dependency). Box `0 0 152 32`, stroke width **6**,
round caps and joins, 32 units tall, letters on a **40-unit pitch**. Always uppercase.

| Letter | Path (before the 40-unit pitch offset) |
| --- | --- |
| V | `M3 3 L16 29 L29 3` |
| E | `M27 3 H6 V29 H27 M6 16 H24` |
| Y | `M3 3 L16 17 L29 3 M16 17 V29` |
| A | `M3 29 L16 3 L29 29 M9 20 H23` |

> **Status:** a first-pass construction, not a finished typographic design. It is not hand-kerned
> (letters sit on a fixed pitch, with no optical spacing adjustments). A professional type review is
> recommended before public launch.

## 4. Lockup

Horizontal: symbol at the left, wordmark at the right, vertically centred.

- Symbol height **48**, wordmark height **24** (75% scale of the 32-unit wordmark), gap **14**.
- The wordmark takes the text colour of its background (Midnight Indigo on light, White on dark).
- The symbol keeps its violet + coral colouring on both light and dark backgrounds.

## 5. App icon

Full-bleed **Midnight Indigo** square; the OS applies its own corner mask, so do not pre-round it. The colour
symbol is centred at **60%** of the canvas (platform safe zone). **No tagline** and no wordmark in the icon.

## 6. Clear space and minimum size

| Rule | Value | Status |
| --- | --- | --- |
| Clear space around symbol or lockup | at least the stroke width of the symbol scaled to size (≈ 16% of symbol height) | proposed |
| Minimum symbol size | **16 px** | checked visually at 16 px |
| Minimum lockup height | **24 px** | proposed, not yet checked on devices |
| Minimum app icon size | 29 px (smallest iOS slot) | checked visually |

## 7. Files

| File | Where | Use |
| --- | --- | --- |
| `veya-symbol.svg` | both | Colour symbol |
| `veya-wordmark.svg` | `public/brand` | Wordmark in Midnight Indigo, for light backgrounds |
| `veya-wordmark-dark.svg` / `-light.svg` | `brand/` | Wordmark for light / dark backgrounds |
| `veya-logo-light.svg` | `public/brand` | Full logo for **light** backgrounds (indigo wordmark) |
| `veya-logo-dark.svg` | `public/brand` | Full logo for **dark** backgrounds (white wordmark) |
| `veya-lockup-on-light/dark.svg`, `veya-lockup-mono-dark/light.svg` | `brand/` | Same lockups plus single-colour versions |
| `veya-symbol-mono-dark.svg` / `-mono-light.svg` | `brand/` | Single-colour symbol |
| `veya-app-icon.svg` | both | 1024 px app icon source |
| `png/*` | `brand/` | Rasterised icons: 1024, 512, 192, 180, favicon 32, symbol 512 (`pnpm brand:rasterize`) |

Notes: `<img>` cannot inherit `currentColor`, so the standalone wordmark file is fixed to Midnight Indigo. In the
React app, `<Logo />` renders the wordmark in `currentColor` instead. Favicon: `apps/web/src/app/icon.svg`;
iOS icon: `apps/web/src/app/apple-icon.png`.

## 8. Accessibility

Logos are exempt from WCAG contrast requirements (SC 1.4.11), but the white wordmark must only sit on dark
surfaces and the indigo wordmark only on light ones. Every file carries a `<title>` and `aria-label` of "VEYA".
In the web app the symbol is decorative (`aria-hidden`) wherever the wordmark or visible text already names the
brand.

## 9. Misuse

Do not: recolour the strokes; swap violet and coral; use coral on a violet background (low contrast);
add gradients, outlines, shadows or glows; rotate, skew or stretch; re-typeset the wordmark in a font; put
the logo on busy imagery without a solid backing; add the tagline to the app icon; use the V alone as a
replacement for the wordmark in running text.
