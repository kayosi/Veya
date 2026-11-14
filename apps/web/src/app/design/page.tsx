import {
  avatarPalette,
  brand,
  contrastRatio,
  derived,
  feedback,
  textScale,
} from "@veya/design-tokens";
import type { Metadata } from "next";
import { Avatar } from "@/components/Avatar";
import { Button, ButtonLink } from "@/components/Button";
import { Chip } from "@/components/Chip";
import { Logo, LogoSymbol } from "@/components/Logo";
import { StatePanel } from "@/components/StatePanel";
import { TextField } from "@/components/TextField";
import { Waveform } from "@/components/Waveform";
import styles from "./design.module.css";

export const metadata: Metadata = {
  title: "Design system",
  description: "VEYA's colours, type, logo and reusable components.",
};

const SWATCHES: Array<{ name: string; hex: string; note: string }> = [
  { name: "Midnight Indigo", hex: brand.midnightIndigo, note: "Dark background, navigation" },
  { name: "Electric Violet", hex: brand.electricViolet, note: "Brand colour" },
  { name: "Living Coral", hex: brand.livingCoral, note: "Human expression" },
  { name: "Fresh Mint", hex: brand.freshMint, note: "Connection, positive" },
  { name: "Soft Cloud", hex: brand.softCloud, note: "Light background" },
  { name: "Deep Slate", hex: brand.deepSlate, note: "Dark cards" },
  { name: "Muted Lavender", hex: brand.mutedLavender, note: "Secondary text (dark)" },
  { name: "White", hex: brand.white, note: "Light surfaces" },
];

const DERIVED: Array<{ name: string; hex: string; on: string; use: string }> = [
  {
    name: "Violet action",
    hex: derived.violetAction,
    on: brand.white,
    use: "Button fill, links on light",
  },
  {
    name: "Violet on dark",
    hex: derived.violetOnDark,
    on: brand.midnightIndigo,
    use: "Links on dark",
  },
  {
    name: "Lavender on light",
    hex: derived.lavenderOnLight,
    on: brand.white,
    use: "Secondary text on light",
  },
  {
    name: "Coral text on light",
    hex: derived.coralTextOnLight,
    on: brand.white,
    use: "Coral text, light theme",
  },
  {
    name: "Mint text on light",
    hex: derived.mintTextOnLight,
    on: brand.white,
    use: "Mint text, light theme",
  },
  {
    name: "Danger (new)",
    hex: feedback.dangerOnLight,
    on: brand.white,
    use: "Errors, light theme",
  },
  {
    name: "Warning (new)",
    hex: feedback.warningOnLight,
    on: brand.white,
    use: "Warnings, light theme",
  },
];

const PEOPLE = ["Amara Okafor", "小林 結衣", "Mateo Álvarez", "Priya Nair"];

export default function DesignPage() {
  return (
    <div className={styles.page}>
      <header className={styles.intro}>
        <Chip tone="neutral">Design system preview</Chip>
        <h1>VEYA design system</h1>
        <p>
          Tokens and components used across the product. Names, people and recordings shown here are
          placeholders for visual review, not real data.
        </p>
      </header>

      <section aria-labelledby="logo">
        <h2 id="logo">Logo</h2>
        <p className={styles.sub}>
          The V Connection: two voices arriving from different heights and meeting as one.
        </p>
        <div className={styles.logoRow}>
          <div className={`${styles.logoCard} ${styles.wide} ${styles.onLight}`}>
            <Logo height={40} />
          </div>
          <div className={`${styles.logoCard} ${styles.wide} ${styles.onDark}`}>
            <Logo height={40} />
          </div>
          <div className={`${styles.logoCard} ${styles.onLight}`}>
            <LogoSymbol size={48} variant="mono" />
          </div>
          <div className={`${styles.logoCard} ${styles.onViolet}`}>
            <LogoSymbol size={48} variant="mono" />
          </div>
        </div>
      </section>

      <section aria-labelledby="colour">
        <h2 id="colour">Colour</h2>
        <p className={styles.sub}>Official palette.</p>
        <ul className={styles.swatches}>
          {SWATCHES.map((s) => (
            <li key={s.name} className={styles.swatch}>
              <span className={styles.chip} style={{ background: s.hex }} />
              <span className={styles.swatchName}>{s.name}</span>
              <code>{s.hex}</code>
              <span className={styles.swatchNote}>{s.note}</span>
            </li>
          ))}
        </ul>
        <h3 className={styles.h3}>Accessible derivatives</h3>
        <p className={styles.sub}>
          Some raw brand pairings fall below WCAG AA (for example white on Electric Violet is{" "}
          {contrastRatio(brand.white, brand.electricViolet).toFixed(2)}:1). These derived shades
          keep the hue and pass. Ratios are computed live.
        </p>
        <ul className={styles.derived}>
          {DERIVED.map((d) => (
            <li key={d.name} className={styles.derivedItem}>
              <span className={styles.derivedSample} style={{ background: d.hex, color: d.on }}>
                Aa
              </span>
              <span>
                <strong>{d.name}</strong> <code>{d.hex}</code>
                <br />
                <span className={styles.swatchNote}>
                  {d.use} · {contrastRatio(d.on, d.hex).toFixed(1)}:1
                </span>
              </span>
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="type">
        <h2 id="type">Typography</h2>
        <p className={styles.sub}>Manrope for headings, Inter for body and UI.</p>
        <div className={styles.typeList}>
          {(Object.keys(textScale) as Array<keyof typeof textScale>).map((k) => {
            const t = textScale[k];
            return (
              <div key={k} className={styles.typeRow}>
                <code>{k}</code>
                <span
                  style={{
                    fontFamily: t.family === "heading" ? "var(--font-heading)" : "var(--font-body)",
                    fontSize: t.size,
                    lineHeight: t.line,
                    fontWeight: t.weight,
                    letterSpacing: t.tracking,
                  }}
                >
                  Hello, world · Привет · 你好 · مرحبا
                </span>
              </div>
            );
          })}
        </div>
      </section>

      <section aria-labelledby="buttons">
        <h2 id="buttons">Buttons and fields</h2>
        <div className={styles.row}>
          <Button>Say hello</Button>
          <Button variant="secondary">Follow</Button>
          <Button variant="ghost">Not now</Button>
          <Button loading>Sending</Button>
          <Button disabled>Unavailable</Button>
          <ButtonLink href="/" size="lg">
            Large link button
          </ButtonLink>
        </div>
        <div className={styles.fields}>
          <TextField
            label="Display name"
            placeholder="How should people call you?"
            hint="Shown on your profile."
          />
          <TextField
            label="Handle"
            defaultValue="Ada L"
            error="Use lowercase letters, digits or underscore."
          />
        </div>
      </section>

      <section aria-labelledby="people">
        <h2 id="people">People and interests</h2>
        <div className={styles.row}>
          {PEOPLE.map((p) => (
            <Avatar key={p} name={p} size="lg" />
          ))}
        </div>
        <div className={styles.row}>
          <Chip tone="connection">Speaks Swahili</Chip>
          <Chip tone="connection">Speaks English</Chip>
          <Chip>Football</Chip>
          <Chip>Cooking</Chip>
          <Chip tone="expressive">Loves singing</Chip>
        </div>
        <p className={styles.sub}>
          Avatar colours: {avatarPalette.length} derived shades, all legible with white initials.
        </p>
      </section>

      <section aria-labelledby="voice">
        <h2 id="voice">Voice</h2>
        <p className={styles.sub}>
          Natural speech is plain violet bars. Musical voice is coral with a melodic contour. These
          are visual placeholders; no audio plays.
        </p>
        <div className={styles.voiceCard}>
          <span className={styles.voiceLabel}>Natural · 0:18</span>
          <Waveform kind="natural" seed="design-natural" progress={0.4} durationSeconds={18} />
        </div>
        <div className={styles.voiceCard}>
          <span className={styles.voiceLabel}>Musical · 0:24</span>
          <Waveform kind="musical" seed="design-musical" progress={0.7} durationSeconds={24} />
        </div>
      </section>

      <section aria-labelledby="states">
        <h2 id="states">States</h2>
        <div className={styles.states}>
          <StatePanel compact kind="loading" title="Finding people…" />
          <StatePanel
            compact
            kind="empty"
            title="No one here yet"
            description="Try another interest or language."
            action={<Button variant="secondary">Change filters</Button>}
          />
          <StatePanel
            compact
            kind="success"
            title="Hello sent"
            description="We'll tell you when they reply."
          />
          <StatePanel
            compact
            kind="error"
            title="Couldn't send"
            description="Check your connection and try again."
            action={<Button variant="secondary">Retry</Button>}
          />
        </div>
      </section>
    </div>
  );
}
