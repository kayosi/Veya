"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { cx } from "@/lib/cx";
import styles from "./Nav.module.css";

export interface NavItem {
  href: string;
  label: string;
  icon: ReactNode;
}

export function Nav({ items }: { items: readonly NavItem[] }) {
  const pathname = usePathname();
  return (
    <nav className={styles.nav} aria-label="Primary">
      <ul className={styles.list}>
        {items.map((item) => {
          const active = item.href === "/" ? pathname === "/" : pathname.startsWith(item.href);
          return (
            <li key={item.href} className={styles.item}>
              <Link
                href={item.href}
                className={cx(styles.link, active && styles.active)}
                aria-current={active ? "page" : undefined}
              >
                <span className={styles.icon}>{item.icon}</span>
                <span className={styles.label}>{item.label}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
