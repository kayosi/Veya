import { WCAG } from "./contrast";

/**
 * Official VEYA brand palette — exactly as specified in the brand system.
 * Do not add brand colours here. Derived/semantic colours live in `derived`.
 */
export const brand = {
  midnightIndigo: "#17182B",
  electricViolet: "#7465F5",
  livingCoral: "#FF758F",
  freshMint: "#56D8C2",
  softCloud: "#F7F7FC",
  deepSlate: "#25263B",
  mutedLavender: "#A7A9BC",
  white: "#FFFFFF",
} as const;

/**
 * Derived colours. These are NOT new brand colours: each is a brand colour mixed
 * toward Midnight Indigo or White so that it keeps its hue while meeting WCAG AA.
 * They exist because several raw brand pairings fail contrast (see docs/design-system.md §3).
 * Every value is verified by tokens.test.ts.
 */
export const derived = {
  /** Electric Violet + 16% Midnight Indigo. Fill for primary actions (white text 5.3:1) and links on light. */
  violetAction: "#6559D5",
  /** Electric Violet + 24% Midnight Indigo. Pressed/hover state. */
  violetActionHover: "#5E53C5",
  /** Electric Violet + 20% White. Links / active labels on dark surfaces. */
  violetOnDark: "#9084F7",
  /** Muted Lavender + 50% Midnight Indigo. Secondary text on light surfaces. */
  lavenderOnLight: "#5F6174",
  /** Living Coral + 20% Midnight Indigo. Coral graphics/indicators on light surfaces (≥3:1). */
  coralOnLight: "#D1627B",
  /** Living Coral + 35% Midnight Indigo. Coral text on light surfaces. */
  coralTextOnLight: "#AE546C",
  /** Fresh Mint + 40% Midnight Indigo. Mint graphics/indicators on light surfaces (≥3:1). */
  mintOnLight: "#3D8B86",
  /** Fresh Mint + 50% Midnight Indigo. Mint text on light surfaces. */
  mintTextOnLight: "#377877",
  /** Muted Lavender + 20% Midnight Indigo. Input/control borders on light (≥3:1). */
  borderStrongLight: "#8A8C9F",
  /** Muted Lavender + 30% Midnight Indigo. Input/control borders on dark (≥3:1). */
  borderStrongDark: "#7C7E91",
  /** Decorative dividers (no contrast requirement). */
  borderSubtleLight: "#E3E4EE",
  borderSubtleDark: "#34364D",
} as const;

/**
 * New SEMANTIC colours (documented per the brand rules). The palette has no
 * error/warning colour, and coral/mint must not double as them.
 */
export const feedback = {
  dangerOnLight: "#C7253E",
  dangerOnDark: "#FF8080",
  warningOnLight: "#8A5300",
  warningOnDark: "#F2B544",
} as const;

/**
 * Initials-avatar backgrounds. All carry white text at ≥4.5:1 in both themes (verified by tests),
 * so they are theme-independent. Derived from brand colours, not new brand colours.
 */
export const avatarPalette = [
  derived.violetAction,
  derived.lavenderOnLight,
  derived.mintTextOnLight,
  derived.coralTextOnLight,
] as const;

export type ThemeName = "light" | "dark";

const light = {
  "bg-canvas": brand.softCloud,
  "bg-surface": brand.white,
  "bg-inverse": brand.midnightIndigo,
  "text-primary": brand.midnightIndigo,
  "text-secondary": derived.lavenderOnLight,
  "text-inverse": brand.white,
  "text-link": derived.violetAction,
  "text-on-action": brand.white,
  "border-subtle": derived.borderSubtleLight,
  "border-strong": derived.borderStrongLight,
  "action-primary": derived.violetAction,
  "action-primary-hover": derived.violetActionHover,
  "accent-brand": brand.electricViolet,
  "accent-expressive": derived.coralOnLight,
  "accent-expressive-text": derived.coralTextOnLight,
  "accent-connection": derived.mintOnLight,
  "accent-connection-text": derived.mintTextOnLight,
  "focus-ring": derived.violetAction,
  "feedback-danger": feedback.dangerOnLight,
  "feedback-warning": feedback.warningOnLight,
  "shadow-sm": "0 1px 2px rgb(23 24 43 / 0.08)",
  "shadow-md": "0 6px 20px rgb(23 24 43 / 0.10)",
} as const;

export type SemanticToken = keyof typeof light;

const dark: Record<SemanticToken, string> = {
  "bg-canvas": brand.midnightIndigo,
  "bg-surface": brand.deepSlate,
  "bg-inverse": brand.softCloud,
  "text-primary": brand.softCloud,
  "text-secondary": brand.mutedLavender,
  "text-inverse": brand.midnightIndigo,
  "text-link": derived.violetOnDark,
  "text-on-action": brand.white,
  "border-subtle": derived.borderSubtleDark,
  "border-strong": derived.borderStrongDark,
  "action-primary": derived.violetAction,
  "action-primary-hover": derived.violetActionHover,
  "accent-brand": brand.electricViolet,
  "accent-expressive": brand.livingCoral,
  "accent-expressive-text": brand.livingCoral,
  "accent-connection": brand.freshMint,
  "accent-connection-text": brand.freshMint,
  "focus-ring": derived.violetOnDark,
  "feedback-danger": feedback.dangerOnDark,
  "feedback-warning": feedback.warningOnDark,
  "shadow-sm": "0 1px 2px rgb(0 0 0 / 0.35)",
  "shadow-md": "0 8px 24px rgb(0 0 0 / 0.45)",
};

export const themes: Record<ThemeName, Record<SemanticToken, string>> = { light, dark };

/** A foreground/background pairing that must meet a minimum WCAG contrast ratio. */
export interface ContrastRequirement {
  fg: SemanticToken;
  bg: SemanticToken;
  min: number;
  usage: string;
}

const T = WCAG.text;
const N = WCAG.nonText;

/** Every pairing the UI is allowed to use. Verified for BOTH themes by tokens.test.ts. */
export const contrastRequirements: readonly ContrastRequirement[] = [
  { fg: "text-primary", bg: "bg-canvas", min: T, usage: "Body text on page" },
  { fg: "text-primary", bg: "bg-surface", min: T, usage: "Body text on cards" },
  { fg: "text-secondary", bg: "bg-canvas", min: T, usage: "Secondary text on page" },
  { fg: "text-secondary", bg: "bg-surface", min: T, usage: "Secondary text on cards" },
  { fg: "text-link", bg: "bg-canvas", min: T, usage: "Links on page" },
  { fg: "text-link", bg: "bg-surface", min: T, usage: "Links on cards" },
  { fg: "text-on-action", bg: "action-primary", min: T, usage: "Primary button label" },
  {
    fg: "text-on-action",
    bg: "action-primary-hover",
    min: T,
    usage: "Primary button label (hover)",
  },
  { fg: "accent-expressive-text", bg: "bg-canvas", min: T, usage: "Coral text on page" },
  { fg: "accent-expressive-text", bg: "bg-surface", min: T, usage: "Coral text on cards" },
  { fg: "accent-connection-text", bg: "bg-canvas", min: T, usage: "Mint text on page" },
  { fg: "accent-connection-text", bg: "bg-surface", min: T, usage: "Mint text on cards" },
  { fg: "feedback-danger", bg: "bg-canvas", min: T, usage: "Error text on page" },
  { fg: "feedback-danger", bg: "bg-surface", min: T, usage: "Error text on cards" },
  { fg: "feedback-warning", bg: "bg-canvas", min: T, usage: "Warning text on page" },
  { fg: "feedback-warning", bg: "bg-surface", min: T, usage: "Warning text on cards" },
  { fg: "text-inverse", bg: "bg-inverse", min: T, usage: "Text on inverse surfaces" },
  { fg: "border-strong", bg: "bg-canvas", min: N, usage: "Control borders on page" },
  { fg: "border-strong", bg: "bg-surface", min: N, usage: "Control borders on cards" },
  { fg: "accent-brand", bg: "bg-canvas", min: N, usage: "Brand graphics/icons on page" },
  { fg: "accent-brand", bg: "bg-surface", min: N, usage: "Brand graphics/icons on cards" },
  { fg: "accent-expressive", bg: "bg-surface", min: N, usage: "Coral graphics on cards" },
  { fg: "accent-connection", bg: "bg-surface", min: N, usage: "Mint graphics on cards" },
  { fg: "action-primary", bg: "bg-canvas", min: N, usage: "Button boundary vs page" },
  { fg: "focus-ring", bg: "bg-canvas", min: N, usage: "Focus indicator on page" },
  { fg: "focus-ring", bg: "bg-surface", min: N, usage: "Focus indicator on cards" },
];
