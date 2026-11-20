"use client";

import type { InterestDto } from "@veya/shared";
import { LANGUAGES } from "@/lib/reference-data";
import { Chip } from "../Chip";
import { SelectField } from "../identity/Fields";
import styles from "./meet.module.css";
import { Toggle } from "./Toggle";

export interface DiscoverFilters {
  language: string;
  interests: string[];
  topic: string;
  availableNow: boolean;
  openToGroups: boolean;
  includeFollowing: boolean;
}
export const NO_FILTERS: DiscoverFilters = {
  language: "",
  interests: [],
  topic: "",
  availableNow: false,
  openToGroups: false,
  includeFollowing: false,
};
export const activeFilterCount = (f: DiscoverFilters) =>
  (f.language ? 1 : 0) +
  f.interests.length +
  (f.topic ? 1 : 0) +
  (f.availableNow ? 1 : 0) +
  (f.openToGroups ? 1 : 0) +
  (f.includeFollowing ? 1 : 0);

export function toQuery(f: DiscoverFilters): Record<string, string | undefined> {
  return {
    language: f.language || undefined,
    interest: f.interests.join(",") || undefined,
    topic: f.topic || undefined,
    availableNow: f.availableNow ? "true" : undefined,
    openToGroups: f.openToGroups ? "true" : undefined,
    includeFollowing: f.includeFollowing ? "true" : undefined,
  };
}

export function Filters({
  value,
  onChange,
  catalog,
}: {
  value: DiscoverFilters;
  onChange: (f: DiscoverFilters) => void;
  catalog: InterestDto[];
}) {
  const set = (patch: Partial<DiscoverFilters>) => onChange({ ...value, ...patch });
  const toggleInterest = (slug: string) =>
    set({
      interests: value.interests.includes(slug)
        ? value.interests.filter((s) => s !== slug)
        : [...value.interests, slug].slice(0, 5),
    });
  return (
    <div className={styles.panel}>
      <div className={styles.row}>
        <SelectField
          label="Language"
          value={value.language}
          onChange={(e) => set({ language: e.target.value })}
        >
          <option value="">Any language</option>
          {LANGUAGES.map((l) => (
            <option key={l.code} value={l.code}>
              {l.name}
            </option>
          ))}
        </SelectField>
        <SelectField
          label="Wants to talk about"
          value={value.topic}
          onChange={(e) => set({ topic: e.target.value })}
        >
          <option value="">Any topic</option>
          {catalog.map((c) => (
            <option key={c.slug} value={c.slug}>
              {c.label}
            </option>
          ))}
        </SelectField>
      </div>
      <fieldset className={styles.group}>
        <legend>Interests (up to 5)</legend>
        <div className={styles.chipRow}>
          {catalog.map((c) => (
            <Chip
              key={c.slug}
              tone="expressive"
              selected={value.interests.includes(c.slug)}
              onToggle={() => toggleInterest(c.slug)}
            >
              {c.label}
            </Chip>
          ))}
        </div>
      </fieldset>
      <Toggle
        id="f-now"
        checked={value.availableNow}
        onChange={(v) => set({ availableNow: v })}
        label="Available to talk now"
        hint="Only people who chose to share that they're free right now."
      />
      <Toggle
        id="f-groups"
        checked={value.openToGroups}
        onChange={(v) => set({ openToGroups: v })}
        label="Up for group conversations"
      />
      <Toggle
        id="f-following"
        checked={value.includeFollowing}
        onChange={(v) => set({ includeFollowing: v })}
        label="Include people I already follow"
      />
    </div>
  );
}
