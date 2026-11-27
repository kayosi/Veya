"use client";

import { REPORT_DETAILS_MAX, REPORT_REASONS, type ReportReason } from "@veya/shared";
import { useState } from "react";
import { IdentityError } from "@/lib/identity-client";
import { talkApi } from "@/lib/talk-client";
import { Button } from "../Button";
import styles from "./talk.module.css";

const LABEL: Record<ReportReason, string> = {
  harassment: "Harassment or bullying",
  spam: "Spam or scams",
  hate: "Hate or discrimination",
  sexual_content: "Sexual content",
  violence_or_threats: "Violence or threats",
  impersonation: "Pretending to be someone else",
  voice_impersonation: "Imitating someone's voice or using a fake voice",
  non_consensual_recording: "Recorded or shared my voice without my consent",
  self_harm: "Talk of suicide or self-harm",
  underage: "Seems to be under 13",
  other: "Something else",
};

export function ReportDialog({
  target,
  id,
  username,
  onClose,
}: {
  target: "user" | "message" | "conversation" | "post";
  id: string;
  /** Lets the person also block this account. */
  username?: string;
  onClose: (done: boolean) => void;
}) {
  const [reason, setReason] = useState<ReportReason>("harassment");
  const [details, setDetails] = useState("");
  const [block, setBlock] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await talkApi.report({
        target,
        id,
        reason,
        ...(details.trim() ? { details: details.trim() } : {}),
        block: Boolean(username) && block,
      });
      setSent(true);
    } catch (e) {
      setError(e instanceof IdentityError ? e.message : "We couldn't send that. Try again.");
    } finally {
      setBusy(false);
    }
  };

  if (sent)
    return (
      <div className={styles.form} role="status">
        <strong>Thanks, we've got your report.</strong>
        <p className={styles.muted}>
          Our team reviews reports. The person isn't told it was you.{" "}
          {username && block ? "They're blocked now." : ""}
        </p>
        <Button onClick={() => onClose(true)}>Done</Button>
      </div>
    );
  return (
    <form
      className={styles.form}
      aria-label="Report"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <strong>Report</strong>
      <label>
        <span className={styles.muted}>What's wrong?</span>
        <select
          className={styles.input}
          value={reason}
          onChange={(e) => setReason(e.target.value as ReportReason)}
        >
          {REPORT_REASONS.map((r) => (
            <option key={r} value={r}>
              {LABEL[r]}
            </option>
          ))}
        </select>
      </label>
      <label>
        <span className={styles.muted}>Anything we should know? (optional)</span>
        <textarea
          className={styles.input}
          rows={3}
          maxLength={REPORT_DETAILS_MAX}
          value={details}
          onChange={(e) => setDetails(e.target.value)}
        />
      </label>
      {username ? (
        <label className={styles.row}>
          <input type="checkbox" checked={block} onChange={(e) => setBlock(e.target.checked)} />
          Also block @{username}
        </label>
      ) : null}
      {error ? (
        <p className={styles.error} role="alert">
          {error}
        </p>
      ) : null}
      <div className={styles.row}>
        <Button type="submit" loading={busy}>
          Send report
        </Button>
        <Button type="button" variant="ghost" onClick={() => onClose(false)}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
