# VEYA design system

Source of truth in code: `packages/design-tokens`. Generated: `apps/web/src/styles/tokens.css`
(`pnpm brand:build`; do not edit). Base theme (reset, typography, focus): `apps/web/src/styles/theme.css`.
Live preview: `/design` in the web app. See also [BRAND_GUIDELINES.md](BRAND_GUIDELINES.md) and
[LOGO_SPECIFICATION.md](LOGO_SPECIFICATION.md).

**Principles:** human · expressive · clean · confident · welcoming · mobile-first · international.
Not a dashboard template; not an audio-workstation or decorative music app.

## 1. Palette (official, unchanged)

| Name | Hex | Role |
| --- | --- | --- |
| Midnight Indigo | `#17182B` | Dark background, navigation |
| Electric Violet | `#7465F5` | Brand colour |
| Living Coral | `#FF758F` | Human expression, musical highlights |
| Fresh Mint | `#56D8C2` | Connection, positive states |
| Soft Cloud | `#F7F7FC` | Light background |
| Deep Slate | `#25263B` | Dark cards |
| Muted Lavender | `#A7A9BC` | Secondary text (dark theme) |
| White | `#FFFFFF` | Light surfaces |

## 2. Contrast findings (measured, WCAG 2.x)

Several **raw brand pairings fail AA** for text and cannot be used as specified:

| Pairing | Ratio | Needed |
| --- | --- | --- |
| White on Electric Violet (primary button) | **4.27** | 4.5 |
| Electric Violet on Soft Cloud (links) | **3.99** | 4.5 |
| Muted Lavender on White / Soft Cloud (secondary text, light theme) | **2.32 / 2.17** | 4.5 |
| Living Coral on White (text) | **2.56** | 4.5 |
| Fresh Mint on White (text) | **1.75** | 4.5 |

Raw colours remain exactly as specified for dark surfaces, large graphics and the logo. For light-theme text
and buttons we use **derived shades** — the brand colour mixed toward Midnight Indigo or White so the hue
is preserved. These are *not* new brand colours; each is documented in `colors.ts` and **verified by 50 automated contrast checks (25 pairings × 2 themes)** (`pnpm --filter @veya/design-tokens test`).

| Derived token | Hex | Derivation | Used for |
| --- | --- | --- | --- |
| `violetAction` | `#6559D5` | Violet + 16% Indigo | Primary button fill (white text 5.3:1), links on light |
| `violetActionHover` | `#5E53C5` | Violet + 24% Indigo | Hover/pressed |
| `violetOnDark` | `#9084F7` | Violet + 20% White | Links, focus ring on dark |
| `lavenderOnLight` | `#5F6174` | Lavender + 50% Indigo | Secondary text on light |
| `coralOnLight` / `coralTextOnLight` | `#D1627B` / `#AE546C` | Coral + 20% / 35% Indigo | Coral graphics / text on light |
| `mintOnLight` / `mintTextOnLight` | `#3D8B86` / `#377877` | Mint + 40% / 50% Indigo | Mint graphics / text on light |
| `borderStrongLight/Dark` | `#8A8C9F` / `#7C7E91` | Lavender + 20% / 30% Indigo | Form-control borders (≥3:1) |

**New semantic colours** (the palette has no error/warning colour): danger `#C7253E` (light) / `#FF8080` (dark);
warning `#8A5300` / `#F2B544`. Coral and mint are deliberately **not** reused as error/success.

> **Decision for you:** the brand document's literal pairings (e.g. white on `#7465F5`) are not accessible.
> This system keeps the exact hex for the brand mark and dark surfaces and uses the derived shades above for
> interactive light-theme UI. If you prefer to change the official violet instead, update `colors.ts` and
> rerun the tests.

## 3. Themes

Light and dark, both complete. Default follows the OS (`prefers-color-scheme`); the user can force
**System / Light / Dark** (stored in `localStorage`, applied before first paint, resilient to blocked storage).
Components use **semantic tokens** (`--color-text-primary`, `--color-action-primary` …), never raw hex.

## 4. Typography

Headings **Manrope**, body/UI **Inter**, self-hosted via `@fontsource-variable` (no third-party font
requests). Fallbacks include Noto Sans for broader script coverage. Scale: display, h1–h3, body-lg, body,
label, small, caption (`textScale`). Uppercase is reserved for the logo.

> Limitation: Manrope and Inter cover Latin, Cyrillic and Greek. CJK, Arabic, Devanagari etc. fall back to system
> fonts. Verify with native speakers before launch in those markets.

## 5. Logo — "V Connection"

Two strokes arrive from **different heights** (two people, not a mirror) and meet as a **V**; their S-curves echo
the movement of speech. No microphones, headphones, notes, equalizer bars or gradients. The wordmark is
custom geometric **VEYA**, drawn as vector strokes (no font dependency).

Full spec: [LOGO_SPECIFICATION.md](LOGO_SPECIFICATION.md). Generated into `brand/` (and the five web files into `apps/web/public/brand/`) by `pnpm brand:build`: colour symbol, mono dark, mono light, wordmark (dark/light),
four horizontal lockups, and a full-bleed **app icon** (Midnight Indigo, symbol in the ~60% safe zone,
no tagline). `pnpm brand:rasterize` produces PNGs (1024/512/192/180, favicon 32). Favicon: `app/icon.svg`;
iOS: `app/apple-icon.png`. Verified legible at 16 px.

> The wordmark is a **first-pass construction**, not a finished typographic design. A professional
> type/brand review before public launch is recommended. It is reproducible from code but not hand-kerned.

## 6. Components (apps/web/src/components)

`Button`/`ButtonLink` (primary, secondary, ghost; loading, disabled), `TextField` (label, hint, error, ARIA wiring),
`Chip` (static or toggle), `Avatar` (photo or initials; non-Latin safe), `StatePanel` (loading, empty, error,
success), `Waveform`, `Logo`/`LogoSymbol`, `ThemeToggle`, `Nav`/`AppShell`, `ApiStatus`.

- **Waveform:** natural speech = plain violet bars; musical voice = coral bars + a thin melodic contour.
  Presentational only — it does not play audio.
- **Touch targets** ≥ 44 px; text inputs 16 px (prevents iOS zoom); visible `:focus-visible` rings;
  `prefers-reduced-motion` respected; skip link; labelled landmarks.
- **Layout:** mobile-first single readable column; bottom nav on phones, left rail ≥ 48rem.

## 7. Rules

New UI uses tokens, not ad-hoc colours. A new colour needs a documented purpose and a contrast test.
Update this document when the system changes.
