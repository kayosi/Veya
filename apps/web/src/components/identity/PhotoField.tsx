"use client";

import type { MeDto } from "@veya/shared";
import { useRef, useState } from "react";
import { IdentityError, idApi, mediaSrc } from "@/lib/identity-client";
import { Avatar } from "../Avatar";
import { Button } from "../Button";
import styles from "./identity.module.css";

export function PhotoField({ me, onChange }: { me: MeDto; onChange: (m: MeDto) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function pick(file: File | undefined) {
    if (!file) return;
    setError(null);
    if (file.size > 5 * 1024 * 1024) return setError("Choose a photo under 5 MB.");
    setBusy(true);
    try {
      onChange((await idApi.uploadAvatar(file)).user);
    } catch (e) {
      setError(e instanceof IdentityError ? e.message : "We couldn't upload that photo.");
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  }
  async function remove() {
    setBusy(true);
    try {
      onChange((await idApi.removeAvatar()).user);
    } catch (e) {
      setError(e instanceof IdentityError ? e.message : "We couldn't remove the photo.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className={styles.stack}>
      <div className={styles.photoRow}>
        <Avatar name={me.profile.displayName} src={mediaSrc(me.profile.avatarUrl)} size="lg" />
        <div className={styles.actions}>
          <input
            ref={input}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            className={styles.hidden}
            tabIndex={-1}
            aria-label="Choose a profile photo"
            onChange={(e) => void pick(e.target.files?.[0])}
          />
          <Button variant="secondary" loading={busy} onClick={() => input.current?.click()}>
            {me.profile.avatarUrl ? "Change photo" : "Add a photo"}
          </Button>
          {me.profile.avatarUrl ? (
            <Button variant="ghost" disabled={busy} onClick={remove}>
              Remove
            </Button>
          ) : null}
        </div>
      </div>
      <p className={styles.muted}>
        Optional. JPEG, PNG or WebP. We resize it and remove hidden data such as the location a
        photo was taken.
      </p>
      {error ? (
        <div className={styles.formError} role="alert">
          {error}
        </div>
      ) : null}
    </div>
  );
}
