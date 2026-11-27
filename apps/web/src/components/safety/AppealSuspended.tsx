"use client";

import Link from "next/link";
import { useState } from "react";
import { IdentityError } from "@/lib/identity-client";
import { safetyApi } from "@/lib/safety-client";
import { Button } from "../Button";
import { TextField } from "../TextField";
import styles from "./safety.module.css";

/** For someone whose account is suspended and who therefore cannot sign in. */
export function AppealSuspended() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);

  if (sent)
    return (
      <div className={styles.page}>
        <h1>Appeal sent</h1>
        <p role="status">
          A moderator who wasn't involved in the original decision will review it. Try signing in
          again later: if the suspension is lifted you'll be able to.{" "}
          <Link href="/login">Go to sign in</Link>
        </p>
      </div>
    );
  return (
    <div className={styles.page}>
      <h1>Appeal a suspension</h1>
      <p className={styles.muted}>
        Your account is suspended, so we ask for your email and password to confirm it's you. You
        can appeal once.
      </p>
      <form
        className={styles.form}
        onSubmit={(e) => {
          e.preventDefault();
          setBusy(true);
          setError(null);
          safetyApi
            .appealSuspended(email.trim(), password, message.trim())
            .then(() => setSent(true))
            .catch((err) =>
              setError(
                err instanceof IdentityError ? err.message : "We couldn't send your appeal.",
              ),
            )
            .finally(() => setBusy(false));
        }}
      >
        <TextField
          label="Email"
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          disabled={busy}
          autoComplete="email"
        />
        <TextField
          label="Password"
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          disabled={busy}
          autoComplete="current-password"
        />
        <label>
          <span className={styles.muted}>What should we reconsider? (10 to 1000 characters)</span>
          <textarea
            className={styles.field}
            rows={5}
            maxLength={1000}
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            disabled={busy}
          />
        </label>
        {error ? (
          <p role="alert" className={styles.error}>
            {error}
          </p>
        ) : null}
        <Button type="submit" disabled={busy || !email || !password || message.trim().length < 10}>
          {busy ? "Sending…" : "Send appeal"}
        </Button>
      </form>
    </div>
  );
}
