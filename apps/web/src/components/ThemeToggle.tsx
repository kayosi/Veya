"use client";

import { useEffect, useState } from "react";
import { applyTheme, readStoredTheme, storeTheme, type ThemePreference } from "@/lib/theme";
import { MonitorIcon, MoonIcon, SunIcon } from "./Icons";
import styles from "./ThemeToggle.module.css";

const OPTIONS: Array<{ value: ThemePreference; label: string; Icon: typeof SunIcon }> = [
  { value: "system", label: "System theme", Icon: MonitorIcon },
  { value: "light", label: "Light theme", Icon: SunIcon },
  { value: "dark", label: "Dark theme", Icon: MoonIcon },
];

export function ThemeToggle() {
  // Start as "system" on both server and client; sync from storage after mount (no hydration mismatch).
  const [pref, setPref] = useState<ThemePreference>("system");
  useEffect(() => setPref(readStoredTheme()), []);

  function choose(next: ThemePreference) {
    setPref(next);
    applyTheme(next);
    storeTheme(next);
  }

  return (
    <fieldset className={styles.group}>
      <legend className={styles.legend}>Appearance</legend>
      {OPTIONS.map(({ value, label, Icon }) => (
        <label key={value} className={styles.option} title={label}>
          <input
            type="radio"
            name="theme"
            value={value}
            checked={pref === value}
            onChange={() => choose(value)}
            className={styles.input}
          />
          <span className={styles.face}>
            <Icon width={18} height={18} />
            <span className={styles.srOnly}>{label}</span>
          </span>
        </label>
      ))}
    </fieldset>
  );
}
