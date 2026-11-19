import Link from "next/link";
import type { ReactNode } from "react";
import styles from "./AppShell.module.css";
import { HeaderAccount } from "./HeaderAccount";
import { Logo } from "./Logo";
import { Nav, type NavItem } from "./Nav";
import { ThemeToggle } from "./ThemeToggle";

/**
 * Responsive shell. Mobile: top bar + fixed bottom navigation. ≥ 48rem: left rail.
 * Content is a single readable column (never a stretched dashboard grid).
 */
export function AppShell({ nav, children }: { nav: readonly NavItem[]; children: ReactNode }) {
  return (
    <div className={styles.shell}>
      <a href="#main" className={styles.skip}>
        Skip to content
      </a>
      <header className={styles.header}>
        <Link href="/" className={styles.brand} aria-label="VEYA home">
          <Logo height={28} />
        </Link>
        <span style={{ display: "inline-flex", alignItems: "center", gap: "0.75rem" }}>
          <HeaderAccount />
          <ThemeToggle />
        </span>
      </header>
      <Nav items={nav} />
      <main id="main" className={styles.main}>
        {children}
      </main>
    </div>
  );
}
