"use client";

import type { ModerationActionDto, StandingDto } from "@veya/shared";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { IdentityError } from "@/lib/identity-client";
import { safetyApi } from "@/lib/safety-client";
import { Button } from "../Button";
import { RequireAuth } from "../identity/RequireAuth";
import { StatePanel } from "../StatePanel";
import styles from "./safety.module.css";

const KIND: Record<ModerationActionDto["kind"], string> = {
  warn: "Warning",
  restrict: "Restriction",
  suspend: "Suspension",
  remove_content: "Content removed",
};
const SCOPE: Record<string, string> = {
  posting: "sharing posts and replies",
  messaging: "sending messages",
  calls: "making calls",
  invitations: "sending conversation invitations",
};
const day = (iso: string) => new Date(iso).toLocaleDateString();

export function AccountStanding() {
  return <RequireAuth>{() => <Standing />}</RequireAuth>;
}

function Standing() {
  const [s, setS] = useState<StandingDto | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const load = useCallback(async () => {
    try {
      setS(await safetyApi.standing());
      setState("ready");
    } catch {
      setState("error");
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className={styles.page}>
      <h1>Account standing</h1>
      <p className={styles.muted}>
        Decisions VEYA moderators have made about your account or your posts. You can appeal any of
        them once, within 30 days; a different moderator reviews it.
      </p>
      {state === "loading" ? <StatePanel kind="loading" title="Loading…" /> : null}
      {state === "error" ? (
        <StatePanel
          kind="error"
          title="We couldn't load this"
          action={<Button onClick={() => void load()}>Try again</Button>}
        />
      ) : null}
      {state === "ready" && s && s.actions.length === 0 ? (
        <StatePanel
          kind="empty"
          title="All good"
          description="No moderation decisions have been made about your account."
        />
      ) : null}
      {s && s.actions.length > 0 ? (
        <ul className={styles.list}>
          {s.actions.map((a) => (
            <Action key={a.id} a={a} onAppealed={() => void load()} />
          ))}
        </ul>
      ) : null}
      <MutedPeople />
      <p className={styles.muted}>
        Something wrong with someone else's behaviour? Use <strong>Report</strong> on their profile,
        post or message. <Link href="/settings">Back to settings</Link>
      </p>
    </div>
  );
}

function Action({ a, onAppealed }: { a: ModerationActionDto; onAppealed: () => void }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <li className={styles.card}>
      <div className={styles.row}>
        <strong>
          {KIND[a.kind]}
          {a.scope ? `: ${SCOPE[a.scope] ?? a.scope}` : ""}
        </strong>
        <span className={styles.tag}>
          {a.reversed ? "Reversed" : a.active ? "In force" : "Ended"}
        </span>
      </div>
      <p>{a.reason}</p>
      <span className={styles.muted}>
        {day(a.createdAt)}
        {a.expiresAt && !a.reversed ? ` · until ${day(a.expiresAt)}` : ""}
      </span>
      {a.appeal ? (
        <p role="status">
          <strong>Your appeal:</strong>{" "}
          {a.appeal.status === "open"
            ? "waiting for review."
            : a.appeal.status === "overturned"
              ? "the decision was reversed."
              : "the decision stands."}
          {a.appeal.decisionNote ? (
            <span className={styles.muted}> “{a.appeal.decisionNote}”</span>
          ) : null}
        </p>
      ) : null}
      {a.canAppeal && !open ? (
        <div>
          <Button variant="secondary" onClick={() => setOpen(true)}>
            Appeal this decision
          </Button>
        </div>
      ) : null}
      {open ? (
        <form
          className={styles.form}
          onSubmit={(e) => {
            e.preventDefault();
            setBusy(true);
            setError(null);
            safetyApi
              .appeal(a.id, text.trim())
              .then(onAppealed)
              .catch((err) =>
                setError(
                  err instanceof IdentityError ? err.message : "We couldn't send your appeal.",
                ),
              )
              .finally(() => setBusy(false));
          }}
        >
          <label>
            <span className={styles.muted}>
              Tell us what you think we got wrong (10 to 1000 characters)
            </span>
            <textarea
              className={styles.field}
              rows={4}
              maxLength={1000}
              value={text}
              onChange={(e) => setText(e.target.value)}
              disabled={busy}
            />
          </label>
          {error ? (
            <p role="alert" className={styles.error}>
              {error}
            </p>
          ) : null}
          <div className={styles.row}>
            <Button type="submit" disabled={busy || text.trim().length < 10}>
              {busy ? "Sending…" : "Send appeal"}
            </Button>
            <Button variant="ghost" onClick={() => setOpen(false)} disabled={busy}>
              Cancel
            </Button>
          </div>
        </form>
      ) : null}
    </li>
  );
}

function MutedPeople() {
  const [items, setItems] = useState<{ username: string; displayName: string }[] | null>(null);
  const [error, setError] = useState(false);
  const load = useCallback(() => {
    safetyApi
      .mutes()
      .then((r) => setItems(r.items))
      .catch(() => setError(true));
  }, []);
  useEffect(load, [load]);
  if (error) return null;
  if (!items) return null;
  return (
    <section className={styles.form} aria-label="Muted people">
      <h2>Muted people</h2>
      <p className={styles.muted}>
        You don't see their posts or notifications. They aren't told, and can still see yours. To
        stop all contact, block them from their profile.
      </p>
      {items.length === 0 ? <p className={styles.muted}>You haven't muted anyone.</p> : null}
      <ul className={styles.list}>
        {items.map((m) => (
          <li key={m.username} className={styles.row}>
            <Link href={`/u/${m.username}`}>
              {m.displayName} <span className={styles.muted}>@{m.username}</span>
            </Link>
            <Button
              variant="ghost"
              onClick={() => void safetyApi.unmute(m.username).then(load, () => setError(true))}
            >
              Unmute
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}
