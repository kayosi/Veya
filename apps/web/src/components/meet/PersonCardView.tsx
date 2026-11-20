"use client";

import type { DiscoverCard } from "@veya/shared";
import Link from "next/link";
import { useState } from "react";
import { IdentityError, idApi, mediaSrc } from "@/lib/identity-client";
import { countryName, languageName } from "@/lib/reference-data";
import { Avatar } from "../Avatar";
import { Button } from "../Button";
import { Chip } from "../Chip";
import { InviteSheet } from "./InviteSheet";
import styles from "./meet.module.css";
import { reasonText } from "./reasons";

export function PersonCardView({
  card,
  label,
  onChange,
}: {
  card: DiscoverCard;
  label: (slug: string) => string;
  onChange: (next: DiscoverCard) => void;
}) {
  const [inviting, setInviting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const first = card.displayName.split(" ")[0] ?? card.displayName;
  const inv = card.invitation;

  async function run(fn: () => Promise<DiscoverCard | null>) {
    setBusy(true);
    setError(null);
    try {
      const next = await fn();
      if (next) onChange(next);
    } catch (e) {
      setError(e instanceof IdentityError ? e.message : "That didn't work. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  const topics = [
    ...new Set([...(card.availability?.topics ?? []), ...card.sharedInterests]),
  ].slice(0, 8);

  return (
    <article className={styles.card} aria-label={card.displayName}>
      <div className={styles.top}>
        <Avatar name={card.displayName} src={mediaSrc(card.avatarUrl)} size="lg" />
        <div>
          <h3 className={styles.name}>
            <Link href={`/u/${card.username}`}>{card.displayName}</Link>
          </h3>
          <p className={styles.sub}>
            @{card.username}
            {card.countryCode ? ` · ${countryName(card.countryCode)}` : ""}
          </p>
        </div>
      </div>

      {card.bio ? <p className={styles.bio}>{card.bio}</p> : null}

      {card.reasons.length ? (
        <ul className={styles.reasons} aria-label={`Why ${first} is suggested`}>
          {card.reasons.map((r) => (
            <li
              key={r.code}
              className={`${styles.reason} ${r.code === "available_now" ? styles.reasonNow : ""} ${r.code === "topic_match" ? styles.reasonTopic : ""}`}
            >
              {reasonText(r, label)}
            </li>
          ))}
        </ul>
      ) : null}

      {card.languages.length ? (
        <div className={styles.chipRow}>
          {card.languages.slice(0, 4).map((l) => (
            <Chip key={l} tone="connection">
              {languageName(l)}
            </Chip>
          ))}
        </div>
      ) : null}

      {card.voiceIntro ? (
        <div>
          <p className={styles.fine}>
            {card.voiceIntro.kind === "musical" ? "Musical voice" : "Hear their voice"} ·{" "}
            {card.voiceIntro.seconds}s
          </p>
          {/* biome-ignore lint/a11y/useMediaCaption: personal voice introduction; no transcript exists */}
          <audio
            className={styles.audio}
            controls
            preload="none"
            src={mediaSrc(card.voiceIntro.url)}
          />
        </div>
      ) : null}

      {inviting ? (
        <InviteSheet
          username={card.username}
          firstName={first}
          topics={topics}
          label={label}
          onCancel={() => setInviting(false)}
          onSent={(i) => {
            setInviting(false);
            onChange({ ...card, invitation: { id: i.id, direction: "sent", status: "pending" } });
          }}
        />
      ) : (
        <div className={styles.actions}>
          {inv?.direction === "received" ? (
            <>
              <Button
                loading={busy}
                onClick={() =>
                  run(async () => {
                    await idApi.answerInvitation(inv.id, "accept");
                    return { ...card, invitation: null };
                  })
                }
              >
                Accept invitation
              </Button>
              <Button
                variant="ghost"
                onClick={() =>
                  run(async () => {
                    await idApi.answerInvitation(inv.id, "decline");
                    return { ...card, invitation: null };
                  })
                }
              >
                Not now
              </Button>
            </>
          ) : inv?.direction === "sent" ? (
            <Button
              variant="secondary"
              loading={busy}
              onClick={() =>
                run(async () => {
                  await idApi.answerInvitation(inv.id, "cancel");
                  return { ...card, invitation: null };
                })
              }
            >
              Invitation sent · Cancel
            </Button>
          ) : card.canInvite ? (
            <Button onClick={() => setInviting(true)}>Say hello</Button>
          ) : null}
          {card.following ? (
            <span className={styles.fine}>Following ✓</span>
          ) : card.requested ? (
            <span className={styles.fine}>Follow requested</span>
          ) : (
            <Button
              variant="secondary"
              loading={busy}
              onClick={() =>
                run(async () => {
                  await idApi.follow(card.username);
                  const p = (await idApi.profile(card.username)).profile;
                  return {
                    ...card,
                    following: Boolean(p.relationship?.following),
                    requested: Boolean(p.relationship?.requested),
                  };
                })
              }
            >
              Follow
            </Button>
          )}
        </div>
      )}
      {!card.canInvite && !inv ? (
        <p className={styles.fine}>{first} isn't taking invitations from everyone right now.</p>
      ) : null}
      {error ? (
        <p className={styles.error} role="alert">
          {error}
        </p>
      ) : null}
    </article>
  );
}
