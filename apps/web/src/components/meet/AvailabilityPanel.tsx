"use client";

import {
  AVAILABLE_NOW_MINUTES,
  type AvailabilityDto,
  type InterestDto,
  MAX_AVAILABILITY_TOPICS,
} from "@veya/shared";
import { useEffect, useState } from "react";
import { IdentityError, idApi } from "@/lib/identity-client";
import { Button } from "../Button";
import { Chip } from "../Chip";
import { StatePanel } from "../StatePanel";
import styles from "./meet.module.css";
import { Toggle } from "./Toggle";

const MINUTES_LABEL: Record<number, string> = {
  30: "30 min",
  60: "1 hour",
  120: "2 hours",
  240: "4 hours",
};

/** Everything here is opt-in. Nothing is shown to anyone until the first switch is turned on. */
export function AvailabilityPanel({ catalog }: { catalog: InterestDto[] }) {
  const [a, setA] = useState<AvailabilityDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    idApi
      .availability()
      .then((r) => setA(r.availability))
      .catch(() => setError("We couldn't load your availability."));
  }, []);

  async function save(patch: Record<string, unknown>) {
    setBusy(true);
    setError(null);
    try {
      setA((await idApi.updateAvailability(patch)).availability);
    } catch (e) {
      setError(e instanceof IdentityError ? e.message : "We couldn't save that. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  if (!a)
    return error ? (
      <StatePanel kind="error" title="Availability unavailable" description={error} compact />
    ) : (
      <StatePanel kind="loading" title="Loading…" compact />
    );

  const until = a.availableUntil ? new Date(a.availableUntil) : null;
  return (
    <section className={styles.panel} aria-labelledby="avail-title">
      <h2 id="avail-title" className={styles.panelTitle}>
        Let people know you're open to talk
      </h2>
      <p className={styles.fine}>
        This is optional and off by default. When it's off, nobody can see these choices and they
        aren't used to suggest you.
      </p>
      <Toggle
        id="a-shared"
        checked={a.shared}
        disabled={busy}
        onChange={(v) => save({ shared: v })}
        label="Share my availability with other people"
        hint="You can turn it off any time. Turning it off also ends “available now”."
      />
      {a.shared ? (
        <>
          <Toggle
            id="a-meet"
            checked={a.openToMeeting}
            disabled={busy}
            onChange={(v) => save({ openToMeeting: v })}
            label="I'm open to meeting new people"
          />
          <Toggle
            id="a-groups"
            checked={a.openToGroups}
            disabled={busy}
            onChange={(v) => save({ openToGroups: v })}
            label="I'm interested in group discussions"
          />
          <fieldset className={styles.group}>
            <legend>Topics I'd love to talk about (up to {MAX_AVAILABILITY_TOPICS})</legend>
            <div className={styles.chipRow}>
              {catalog.map((c) => {
                const on = a.topics.includes(c.slug);
                return (
                  <Chip
                    key={c.slug}
                    tone="expressive"
                    selected={on}
                    onToggle={() => {
                      if (busy) return;
                      const next = on
                        ? a.topics.filter((t) => t !== c.slug)
                        : [...a.topics, c.slug];
                      if (next.length <= MAX_AVAILABILITY_TOPICS) void save({ topics: next });
                    }}
                  >
                    {c.label}
                  </Chip>
                );
              })}
            </div>
          </fieldset>
          <fieldset className={styles.group}>
            <legend>Available for a conversation right now</legend>
            {until ? (
              <div className={styles.row}>
                <span>
                  You're showing as available until{" "}
                  <strong>
                    {until.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                  </strong>
                  .
                </span>
                <Button
                  variant="secondary"
                  loading={busy}
                  onClick={() => save({ availableNowMinutes: null })}
                >
                  I'm not available
                </Button>
              </div>
            ) : (
              <div className={styles.chipRow}>
                {AVAILABLE_NOW_MINUTES.map((m) => (
                  <Button
                    key={m}
                    variant="secondary"
                    disabled={busy}
                    onClick={() => save({ availableNowMinutes: m })}
                  >
                    {MINUTES_LABEL[m]}
                  </Button>
                ))}
              </div>
            )}
            <p className={styles.fine}>
              It switches itself off, so you never stay “available” by accident.
            </p>
          </fieldset>
        </>
      ) : null}
      <Toggle
        id="a-country"
        checked={a.preferSameCountry}
        disabled={busy}
        onChange={(v) => save({ preferSameCountry: v })}
        label="Prefer people from my country"
        hint="Only works when you and they both choose to show your country in Settings. We never use precise location."
      />
      {error ? (
        <p className={styles.error} role="alert">
          {error}
        </p>
      ) : null}
    </section>
  );
}
