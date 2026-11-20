"use client";

import { INVITE_NOTE_MAX } from "@veya/shared";
import { type FormEvent, useState } from "react";
import { IdentityError, idApi } from "@/lib/identity-client";
import { Button } from "../Button";
import { SelectField, TextAreaField } from "../identity/Fields";
import styles from "./meet.module.css";

/** A short, optional note and an optional topic. No links, no pressure: the other person can say "not now". */
export function InviteSheet({
  username,
  firstName,
  topics,
  label,
  onSent,
  onCancel,
}: {
  username: string;
  firstName: string;
  /** Interest slugs worth offering as a topic (shared interests and their stated topics). */
  topics: string[];
  label: (slug: string) => string;
  onSent: (invitation: { id: string }) => void;
  onCancel: () => void;
}) {
  const [note, setNote] = useState("");
  const [topic, setTopic] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldError, setFieldError] = useState<string | undefined>();

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setFieldError(undefined);
    try {
      const body: { username: string; note?: string; topic?: string } = { username };
      if (note.trim()) body.note = note.trim();
      if (topic) body.topic = topic;
      onSent((await idApi.invite(body)).invitation);
    } catch (x) {
      if (x instanceof IdentityError && x.fields.note) setFieldError(x.fields.note);
      else
        setError(
          x instanceof IdentityError ? x.message : "We couldn't send that. Please try again.",
        );
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className={styles.sheet} onSubmit={submit} aria-label={`Invitation to ${firstName}`}>
      <TextAreaField
        label={`Say hello to ${firstName} (optional)`}
        value={note}
        maxLength={INVITE_NOTE_MAX}
        rows={2}
        placeholder="e.g. I saw we both love football. Fancy a chat?"
        onChange={(e) => setNote(e.target.value)}
        error={fieldError}
        hint="A friendly line is enough. Links aren't allowed."
      />
      <div className={styles.counter} aria-hidden="true">
        {note.length}/{INVITE_NOTE_MAX}
      </div>
      {topics.length ? (
        <SelectField
          label="About (optional)"
          value={topic}
          onChange={(e) => setTopic(e.target.value)}
        >
          <option value="">No particular topic</option>
          {topics.map((t) => (
            <option key={t} value={t}>
              {label(t)}
            </option>
          ))}
        </SelectField>
      ) : null}
      {error ? (
        <p className={styles.error} role="alert">
          {error}
        </p>
      ) : null}
      <div className={styles.actions}>
        <Button type="submit" loading={busy}>
          Send invitation
        </Button>
        <Button variant="ghost" onClick={onCancel}>
          Not now
        </Button>
      </div>
      <p className={styles.fine}>
        {firstName} can accept or decline. They won't be pressured, and you can cancel any time.
      </p>
    </form>
  );
}
