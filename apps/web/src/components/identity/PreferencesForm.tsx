"use client";

import type { MeDto, Preferences } from "@veya/shared";
import { type FormEvent, useState } from "react";
import { IdentityError, idApi } from "@/lib/identity-client";
import { Button } from "../Button";
import { CheckboxField, ChoiceField } from "./Fields";
import styles from "./identity.module.css";

const AUDIENCE = [
  { value: "everyone", label: "Anyone" },
  { value: "following", label: "People I follow" },
  { value: "nobody", label: "No one" },
] as const;

/** section: privacy = who sees/contacts you; notifications = what we notify; all = both. */
export function PreferencesForm({
  me,
  section,
  submitLabel = "Save",
  onSaved,
}: {
  me: MeDto;
  section: "privacy" | "notifications" | "all";
  submitLabel?: string;
  onSaved: (m: MeDto) => void;
}) {
  const [p, setP] = useState<Preferences>(me.preferences);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const set = <K extends keyof Preferences>(k: K, v: Preferences[K]) => {
    setP({ ...p, [k]: v });
    setSaved(false);
  };

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const { preferences } = await idApi.updatePreferences(p);
      onSaved({ ...me, preferences });
      setSaved(true);
    } catch (err) {
      setError(err instanceof IdentityError ? err.message : "We couldn't save that.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className={styles.form} onSubmit={submit}>
      {error ? (
        <div className={styles.formError} role="alert">
          {error}
        </div>
      ) : null}
      {section !== "notifications" ? (
        <>
          <ChoiceField
            legend="Who can see your profile"
            value={p.profileVisibility}
            onChange={(v) => set("profileVisibility", v)}
            options={[
              {
                value: "public",
                label: "Anyone",
                description: "including people who aren't signed in",
              },
              { value: "members", label: "VEYA members only" },
              {
                value: "followers",
                label: "Approved followers only",
                description: "others see just your name and photo, and must request to follow",
              },
            ]}
          />
          <ChoiceField
            legend="Can people find you in discovery?"
            value={p.discoveryVisibility}
            onChange={(v) => set("discoveryVisibility", v)}
            options={[
              { value: "everyone", label: "Yes, include me when people discover others" },
              {
                value: "hidden",
                label: "No, only people with my link can find me",
                description: "discovery itself is coming soon; this choice is already enforced",
              },
            ]}
          />
          <ChoiceField
            legend="Who can message you"
            value={p.whoCanMessage}
            onChange={(v) => set("whoCanMessage", v)}
            options={AUDIENCE}
          />
          <ChoiceField
            legend="Who can invite you to a conversation"
            value={p.whoCanInvite}
            onChange={(v) => set("whoCanInvite", v)}
            options={AUDIENCE}
          />
          <ChoiceField
            legend="Location"
            hint="We never ask for or store your precise location."
            value={p.locationSharing}
            onChange={(v) => set("locationSharing", v)}
            options={[
              { value: "off", label: "Don't show where I'm from" },
              { value: "country", label: "Show my country on my profile" },
            ]}
          />
        </>
      ) : null}
      {section !== "privacy" ? (
        <fieldset className={styles.stack} style={{ border: 0, padding: 0, margin: 0 }}>
          <legend>Notify me about</legend>
          <CheckboxField
            label="New followers"
            checked={p.notifyNewFollower}
            onChange={(v) => set("notifyNewFollower", v)}
          />
          <CheckboxField
            label="Follow requests"
            checked={p.notifyFollowRequest}
            onChange={(v) => set("notifyFollowRequest", v)}
          />
          <CheckboxField
            label="Messages"
            checked={p.notifyMessages}
            onChange={(v) => set("notifyMessages", v)}
          />
          <CheckboxField
            label="Let people see when I've read their messages (you only see theirs if you share yours)"
            checked={p.sendReadReceipts}
            onChange={(v) => set("sendReadReceipts", v)}
          />
          <CheckboxField
            label="Conversation invitations"
            checked={p.notifyInvites}
            onChange={(v) => set("notifyInvites", v)}
          />
          <CheckboxField
            label="Reactions to my posts"
            checked={p.notifyReactions}
            onChange={(v) => set("notifyReactions", v)}
          />
          <CheckboxField
            label="Replies and voice replies"
            checked={p.notifyReplies}
            onChange={(v) => set("notifyReplies", v)}
          />
          <CheckboxField
            label="Mentions"
            checked={p.notifyMentions}
            onChange={(v) => set("notifyMentions", v)}
          />
          <CheckboxField
            label="Community activity (invitations, requests, new discussions you follow)"
            checked={p.notifyCommunity}
            onChange={(v) => set("notifyCommunity", v)}
          />
          <CheckboxField
            label="Gentle reminders about invitations waiting for you (at most one a week, off by default)"
            checked={p.notifyReminders}
            onChange={(v) => set("notifyReminders", v)}
          />
          <CheckboxField
            label="Product news by email"
            checked={p.notifyProductEmail}
            onChange={(v) => set("notifyProductEmail", v)}
          />
          <CheckboxField
            label="Don't record what I view or play (feed insights for authors and ranking then ignore my activity)"
            checked={p.analyticsOptOut}
            onChange={(v) => set("analyticsOptOut", v)}
          />
          <p className={styles.muted}>
            Security emails (password and email changes) can't be turned off. These choices apply to
            the notification center and, if you turn it on, to push notifications.
          </p>
        </fieldset>
      ) : null}
      <div className={styles.actions}>
        <Button type="submit" loading={busy}>
          {submitLabel}
        </Button>
        {saved ? (
          <span role="status" className={styles.muted}>
            Saved ✓
          </span>
        ) : null}
      </div>
    </form>
  );
}
