"use client";

import { MAX_VOICE_MESSAGE_SECONDS, MESSAGE_MAX_CHARS } from "@veya/shared";
import { useEffect, useRef, useState } from "react";
import { useRecorder } from "@/lib/recorder";
import { type SavedItem, voiceApi } from "@/lib/voice-client";
import { Button } from "../Button";
import styles from "./talk.module.css";

export interface ComposerProps {
  disabled?: boolean;
  onText: (body: string) => void;
  onVoice: (blob: Blob) => void;
  onSaved: (savedId: string) => void;
}

/** Text, a recorded natural voice message, or a musical message kept in the voice studio. */
export function Composer({ disabled, onText, onVoice, onSaved }: ComposerProps) {
  const [text, setText] = useState("");
  const rec = useRecorder();
  const [saved, setSaved] = useState<SavedItem[] | null>(null);
  const [savedErr, setSavedErr] = useState<string | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const field = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (rec.state.status !== "done") return setPreview(null);
    const url = URL.createObjectURL(rec.state.blob);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [rec.state]);

  const send = () => {
    const body = text.trim();
    if (!body || disabled) return;
    onText(body);
    setText("");
    field.current?.focus();
  };
  const openStudio = async () => {
    setSavedErr(null);
    try {
      setSaved(await voiceApi.listSaved());
    } catch {
      setSaved([]);
      setSavedErr("The musical voice studio isn't reachable right now.");
    }
  };

  if (rec.state.status === "recording" || rec.state.status === "requesting")
    return (
      <div className={styles.composer}>
        <div className={styles.row} role="status">
          <span>
            {rec.state.status === "requesting"
              ? "Waiting for your microphone…"
              : `Recording ${Math.floor(rec.state.seconds)}s / ${MAX_VOICE_MESSAGE_SECONDS}s`}
          </span>
          <Button onClick={rec.stop} disabled={rec.state.status !== "recording"}>
            Stop
          </Button>
        </div>
      </div>
    );
  if (rec.state.status === "done")
    return (
      <div className={styles.composer}>
        {/* biome-ignore lint/a11y/useMediaCaption: user-recorded voice preview */}
        {preview ? <audio controls src={preview} className={styles.audio} /> : null}
        <div className={styles.row}>
          <Button
            onClick={() => {
              if (rec.state.status === "done") onVoice(rec.state.blob);
              rec.reset();
            }}
            disabled={disabled}
          >
            Send voice message
          </Button>
          <Button variant="ghost" onClick={rec.reset}>
            Discard
          </Button>
        </div>
      </div>
    );

  return (
    <div className={styles.composer}>
      {rec.state.status === "error" ? (
        <p className={styles.error} role="alert">
          {rec.state.message}
        </p>
      ) : null}
      {saved ? (
        <fieldset className={styles.form} aria-label="Musical messages you kept">
          <strong>Send a musical message</strong>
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
                    onSaved(s.id);
                    setSaved(null);
                  }}
                >
                  Send
                </Button>
              </li>
            ))}
          </ul>
          <Button variant="ghost" onClick={() => setSaved(null)}>
            Close
          </Button>
        </fieldset>
      ) : null}
      <div className={styles.composerRow}>
        <textarea
          ref={field}
          className={styles.input}
          rows={1}
          value={text}
          maxLength={MESSAGE_MAX_CHARS}
          aria-label="Message"
          placeholder="Write a message"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              send();
            }
          }}
        />
        <Button onClick={send} disabled={disabled || text.trim() === ""}>
          Send
        </Button>
      </div>
      <div className={styles.menu}>
        <Button variant="secondary" onClick={() => void rec.start()} disabled={disabled}>
          Record voice
        </Button>
        <Button variant="ghost" onClick={() => void openStudio()} disabled={disabled}>
          Musical message
        </Button>
      </div>
    </div>
  );
}
