"use client";

import { MAX_VOICE_INTRO_SECONDS, type MeDto } from "@veya/shared";
import Link from "next/link";
import { useEffect, useState } from "react";
import { IdentityError, idApi, mediaSrc } from "@/lib/identity-client";
import { useRecorder } from "@/lib/recorder";
import { Button } from "../Button";
import { Chip } from "../Chip";
import styles from "./identity.module.css";

/** Optional voice introduction. Natural speech first; the musical studio is an optional extra. */
export function VoiceIntroField({ me, onChange }: { me: MeDto; onChange: (m: MeDto) => void }) {
  const rec = useRecorder();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const intro = me.profile.voiceIntro;

  const blob = rec.state.status === "done" ? rec.state.blob : null;
  useEffect(() => {
    if (!blob) return setPreview(null);
    const url = URL.createObjectURL(blob);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [blob]);

  // Stop automatically at the introduction limit (the recorder's own cap is longer).
  useEffect(() => {
    if (rec.state.status === "recording" && rec.state.seconds >= MAX_VOICE_INTRO_SECONDS)
      rec.stop();
  }, [rec]);

  async function save() {
    if (!blob) return;
    setBusy(true);
    setError(null);
    try {
      onChange((await idApi.uploadVoiceIntro(blob)).user);
      rec.reset();
    } catch (e) {
      setError(e instanceof IdentityError ? e.message : "We couldn't save that recording.");
    } finally {
      setBusy(false);
    }
  }
  async function remove() {
    setBusy(true);
    try {
      onChange((await idApi.removeVoiceIntro()).user);
    } catch (e) {
      setError(e instanceof IdentityError ? e.message : "We couldn't remove it.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={styles.stack}>
      {intro ? (
        <div className={styles.stack}>
          <div className={styles.actions}>
            <Chip tone={intro.kind === "musical" ? "expressive" : "connection"}>
              {intro.kind === "musical" ? "Musical voice" : "Natural voice"}
            </Chip>
            <span className={styles.muted}>{intro.seconds}s</span>
          </div>
          {/* biome-ignore lint/a11y/useMediaCaption: a personal voice introduction has no captions available */}
          <audio className={styles.audio} controls preload="none" src={mediaSrc(intro.url)} />
          <div className={styles.actions}>
            <Button variant="ghost" disabled={busy} onClick={remove}>
              Remove introduction
            </Button>
          </div>
        </div>
      ) : null}

      {rec.state.status === "idle" || rec.state.status === "error" ? (
        <div className={styles.actions}>
          <Button variant="secondary" onClick={() => void rec.start()}>
            {intro ? "Record a new one" : "Record an introduction"}
          </Button>
        </div>
      ) : null}
      {rec.state.status === "requesting" ? (
        <p className={styles.muted} role="status">
          Waiting for microphone permission…
        </p>
      ) : null}
      {rec.state.status === "recording" ? (
        <div className={styles.actions}>
          <span role="status">
            <span className={styles.recDot} aria-hidden="true" />
            Recording {Math.floor(rec.state.seconds)}s / {MAX_VOICE_INTRO_SECONDS}s
          </span>
          <Button onClick={rec.stop}>Stop</Button>
        </div>
      ) : null}
      {preview ? (
        <div className={styles.stack}>
          {/* biome-ignore lint/a11y/useMediaCaption: the user's own just-recorded clip */}
          <audio className={styles.audio} controls src={preview} />
          <div className={styles.actions}>
            <Button loading={busy} onClick={save}>
              Use this
            </Button>
            <Button variant="ghost" disabled={busy} onClick={rec.reset}>
              Discard
            </Button>
          </div>
        </div>
      ) : null}
      {rec.state.status === "error" ? (
        <div className={styles.formError} role="alert">
          {rec.state.message}
        </div>
      ) : null}
      {error ? (
        <div className={styles.formError} role="alert">
          {error}
        </div>
      ) : null}
      <p className={styles.muted}>
        Optional, up to {MAX_VOICE_INTRO_SECONDS} seconds, in your natural voice. Want a creative
        touch? Make a musical version in the{" "}
        <Link href="/voice" className={styles.inlineLink}>
          voice studio
        </Link>
        , then choose “Use as my voice introduction”. Listeners see which kind it is.
      </p>
    </div>
  );
}
