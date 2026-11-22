"use client";

import { useEffect, useRef, useState } from "react";
import { clock } from "@/lib/express-client";
import { useRecorder } from "@/lib/recorder";
import { audioUrl, type SavedItem, voiceApi } from "@/lib/voice-client";
import { Button } from "../Button";
import styles from "./express.module.css";

export type VoiceSource = { kind: "recording"; blob: Blob } | { kind: "musical"; savedId: string };

/**
 * Record a natural voice (with a preview before anything is sent) or pick a musical result that was kept in
 * the voice studio. Nothing is uploaded here: the parent decides when to publish.
 */
export function VoiceCapture({
  maxSeconds,
  value,
  onChange,
  disabled,
}: {
  maxSeconds: number;
  value: VoiceSource | null;
  onChange: (v: VoiceSource | null) => void;
  disabled?: boolean;
}) {
  const rec = useRecorder(maxSeconds);
  const [saved, setSaved] = useState<SavedItem[] | null>(null);
  const [savedErr, setSavedErr] = useState<string | null>(null);
  const [preview, setPreview] = useState<string | undefined>();

  const emit = useRef(onChange);
  emit.current = onChange;
  useEffect(() => {
    if (rec.state.status === "done") emit.current({ kind: "recording", blob: rec.state.blob });
  }, [rec.state]);
  useEffect(() => {
    if (value?.kind !== "recording") return setPreview(undefined);
    const url = URL.createObjectURL(value.blob);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [value]);

  const openStudio = async () => {
    setSavedErr(null);
    try {
      setSaved(await voiceApi.listSaved());
    } catch {
      setSaved([]);
      setSavedErr("The musical voice studio isn't reachable right now.");
    }
  };
  const reset = () => {
    rec.reset();
    onChange(null);
  };

  if (rec.state.status === "requesting" || rec.state.status === "recording")
    return (
      <div className={styles.row} role="status">
        <span className={styles.recDot} aria-hidden="true" />
        <span className={styles.grow}>
          {rec.state.status === "requesting"
            ? "Waiting for your microphone…"
            : `Recording ${clock(rec.state.seconds)} / ${clock(maxSeconds)}`}
        </span>
        <Button onClick={rec.stop} disabled={rec.state.status !== "recording"}>
          Stop
        </Button>
      </div>
    );

  if (value) {
    const musicalItem =
      value.kind === "musical" ? saved?.find((s) => s.id === value.savedId) : undefined;
    return (
      <div className={styles.page}>
        <span className={styles.muted}>
          {value.kind === "musical"
            ? "Musical voice from your studio"
            : "Your recording. Listen before you share."}
        </span>
        {/* biome-ignore lint/a11y/useMediaCaption: user voice preview */}
        <audio
          controls
          className={styles.audio}
          src={
            value.kind === "recording"
              ? preview
              : musicalItem
                ? audioUrl(musicalItem.audio.mp3)
                : undefined
          }
        />
        <div className={styles.actions}>
          <Button variant="ghost" onClick={reset} disabled={disabled}>
            Start over
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className={styles.page}>
      {rec.state.status === "error" ? (
        <p className={styles.error} role="alert">
          {rec.state.message}
        </p>
      ) : null}
      <div className={styles.actions}>
        <Button onClick={() => void rec.start()} disabled={disabled}>
          Record
        </Button>
        <Button variant="secondary" onClick={() => void openStudio()} disabled={disabled}>
          Use a musical voice
        </Button>
      </div>
      {saved ? (
        <fieldset className={styles.form} aria-label="Musical voices you kept">
          <strong>Your musical voices</strong>
          {savedErr ? <p className={styles.error}>{savedErr}</p> : null}
          {saved.length === 0 && !savedErr ? (
            <p className={styles.muted}>
              Nothing kept yet. Make one in the Voice studio and keep it.
            </p>
          ) : null}
          <ul className={styles.list}>
            {saved.map((s) => (
              <li key={s.id} className={styles.row}>
                <span className={styles.grow}>
                  {s.mode} {s.seconds ? `· ${Math.round(s.seconds)}s` : ""}
                </span>
                <Button
                  variant="secondary"
                  onClick={() => {
                    onChange({ kind: "musical", savedId: s.id });
                  }}
                >
                  Choose
                </Button>
              </li>
            ))}
          </ul>
          <Button variant="ghost" onClick={() => setSaved(null)}>
            Close
          </Button>
        </fieldset>
      ) : null}
    </div>
  );
}
