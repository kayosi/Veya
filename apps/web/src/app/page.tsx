import { ApiStatus } from "@/components/ApiStatus";
import { ButtonLink } from "@/components/Button";
import { Chip } from "@/components/Chip";
import { LogoSymbol } from "@/components/Logo";
import { Waveform } from "@/components/Waveform";
import styles from "./home.module.css";

const JOURNEY = [
  { step: "Discover", line: "Find people by shared interests and languages." },
  { step: "Meet", line: "Say hello without having to post anything first." },
  { step: "Talk", line: "Voice, messages and live conversation." },
  { step: "Express", line: "Natural voice, musical voice, text and video." },
  { step: "Connect again", line: "Pick up where you left off." },
] as const;

const PILLARS = [
  {
    name: "Meet",
    tone: "connection",
    text: "Discover people, form connections and find conversations.",
  },
  {
    name: "Talk",
    tone: "brand",
    text: "Communicate through natural voice, messages and live conversation.",
  },
  {
    name: "Express",
    tone: "expressive",
    text: "Share natural voice, musical voice, text and video.",
  },
] as const;

export default function HomePage() {
  return (
    <>
      <section className={styles.hero} aria-labelledby="hero-title">
        <div className={styles.mark}>
          <LogoSymbol size={72} />
        </div>
        <Chip tone="expressive">Foundation build</Chip>
        <h1 id="hero-title">Your voice. Your world.</h1>
        <p className={styles.lede}>
          VEYA is a place to meet people, talk the way you actually talk, and express yourself —
          with your own voice, or with a musical one.
        </p>
        <div>
          <ButtonLink href="/meet">Meet people</ButtonLink>
        </div>
        <div className={styles.waves} aria-hidden="true">
          <Waveform kind="natural" seed="veya-hello" progress={0.55} />
          <Waveform kind="musical" seed="veya-song" progress={0.3} />
        </div>
      </section>

      <section className={styles.section} aria-labelledby="journey-title">
        <h2 id="journey-title">How people will use VEYA</h2>
        <ol className={styles.journey}>
          {JOURNEY.map((j) => (
            <li key={j.step} className={styles.journeyItem}>
              <span className={styles.journeyStep}>{j.step}</span>
              <span className={styles.journeyLine}>{j.line}</span>
            </li>
          ))}
        </ol>
      </section>

      <section className={styles.section} aria-labelledby="pillars-title">
        <h2 id="pillars-title">Three things, one place</h2>
        <ul className={styles.pillars}>
          {PILLARS.map((p) => (
            <li key={p.name} className={`${styles.pillar} ${styles[p.tone]}`}>
              <h3>{p.name}</h3>
              <p>{p.text}</p>
              <span className={styles.status}>Not built yet</span>
            </li>
          ))}
        </ul>
      </section>

      <section className={styles.section} aria-labelledby="status-title">
        <h2 id="status-title">Build status</h2>
        <p className={styles.note}>
          This is the project foundation: design system, API and database. No social features are
          live yet.
        </p>
        <ApiStatus />
      </section>
    </>
  );
}
