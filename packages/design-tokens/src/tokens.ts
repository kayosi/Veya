/** Non-colour design tokens: typography, spacing, radii, motion, layout. */

export const fontFamily = {
  /** Manrope for headings. Self-hosted via @fontsource-variable (no third-party font requests). */
  heading:
    '"Manrope Variable", ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Noto Sans", "Helvetica Neue", Arial, sans-serif',
  /** Inter for body text and UI labels. "Noto Sans" fallback covers many non-Latin scripts. */
  body: '"Inter Variable", ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Noto Sans", "Helvetica Neue", Arial, sans-serif',
} as const;

export interface TextStyle {
  size: string;
  line: string;
  weight: number;
  tracking: string;
  family: "heading" | "body";
}

export const textScale = {
  display: { size: "2.5rem", line: "3rem", weight: 800, tracking: "-0.025em", family: "heading" },
  h1: { size: "2rem", line: "2.5rem", weight: 800, tracking: "-0.02em", family: "heading" },
  h2: { size: "1.5rem", line: "2rem", weight: 700, tracking: "-0.015em", family: "heading" },
  h3: { size: "1.25rem", line: "1.75rem", weight: 700, tracking: "-0.01em", family: "heading" },
  "body-lg": { size: "1.125rem", line: "1.75rem", weight: 400, tracking: "0", family: "body" },
  body: { size: "1rem", line: "1.5rem", weight: 400, tracking: "0", family: "body" },
  label: { size: "0.9375rem", line: "1.25rem", weight: 600, tracking: "0", family: "body" },
  small: { size: "0.875rem", line: "1.25rem", weight: 400, tracking: "0", family: "body" },
  caption: { size: "0.75rem", line: "1rem", weight: 500, tracking: "0.01em", family: "body" },
} as const satisfies Record<string, TextStyle>;

/** 4px base grid, expressed in rem. */
export const space = {
  0: "0",
  1: "0.25rem",
  2: "0.5rem",
  3: "0.75rem",
  4: "1rem",
  5: "1.25rem",
  6: "1.5rem",
  8: "2rem",
  10: "2.5rem",
  12: "3rem",
  16: "4rem",
} as const;

/** "Rounded but restrained". */
export const radius = {
  sm: "0.5rem",
  md: "0.75rem",
  lg: "1rem",
  xl: "1.5rem",
  full: "9999px",
} as const;

export const motion = {
  durationFast: "120ms",
  durationBase: "200ms",
  durationSlow: "320ms",
  easeStandard: "cubic-bezier(0.2, 0, 0, 1)",
  easeEmphasized: "cubic-bezier(0.3, 0, 0, 1.15)",
} as const;

/** Mobile-first breakpoints (min-width). */
export const breakpoints = {
  sm: "40rem",
  md: "48rem",
  lg: "64rem",
  xl: "80rem",
} as const;

export const layout = {
  /** Minimum touch target (WCAG 2.5.8 / platform guidance). */
  touchTarget: "2.75rem",
  contentMaxWidth: "42rem",
  shellMaxWidth: "72rem",
  bottomNavHeight: "4rem",
} as const;

export const zIndex = { nav: 10, overlay: 50, toast: 60 } as const;
