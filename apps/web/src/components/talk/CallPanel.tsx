"use client";

import { useEffect, useRef } from "react";
import { type CallPhase, type Quality, useCall } from "@/lib/call";
import { mediaSrc } from "@/lib/identity-client";
import { useRealtime } from "@/lib/realtime";
import { Avatar } from "../Avatar";
import { Button } from "../Button";
import styles from "./talk.module.css";

export const STATUS_TEXT: Record<CallPhase, string> = {
  idle: "",
  "requesting-mic": "Waiting for your microphone…",
  outgoing: "Calling…",
  incoming: "is calling you",
  connecting: "Connecting…",
  connected: "Connected",
  reconnecting: "Reconnecting…",
  ended: "",
};
const QUALITY_TEXT: Record<Quality, string> = {
  unknown: "Checking connection…",
  good: "Good connection",
  fair: "Connection is so-so",
  poor: "Poor connection",
};
export const formatDuration = (s: number): string =>
  `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

/** The one live-call surface: incoming ring, calling, in-call controls, and what happened. */
export function CallPanel() {
  const { state, answer, decline, hangup, toggleMute, dismiss } = useCall();
  const rt = useRealtime();
  const audio = useRef<HTMLAudioElement>(null);
  useEffect(() => {
    if (audio.current) audio.current.srcObject = state.remoteStream;
  }, [state.remoteStream]);

  if (state.phase === "idle") return null;
  const person = state.call?.person;
  const live = ["connecting", "connected", "reconnecting"].includes(state.phase);
  return (
    <section
      className={styles.call}
      aria-label="Voice call"
      data-testid="call-panel"
      data-phase={state.phase}
    >
      {/* biome-ignore lint/a11y/useMediaCaption: live call audio, there is no recording to caption */}
      <audio ref={audio} autoPlay data-testid="remote-audio" />
      <div className={styles.row}>
        {person ? <Avatar name={person.displayName} src={mediaSrc(person.avatarUrl)} /> : null}
        <div className={styles.grow}>
          <div className={styles.title}>{person?.displayName ?? "Voice call"}</div>
          <div
            className={styles.callStatus}
            role="status"
            aria-live="polite"
            data-testid="call-status"
          >
            {state.phase === "ended"
              ? (state.message ?? "Call ended.")
              : state.phase === "incoming"
                ? "is calling you"
                : STATUS_TEXT[state.phase]}
            {state.phase === "connected" ? ` · ${formatDuration(state.seconds)}` : ""}
          </div>
          {state.message && state.phase !== "ended" ? (
            <div className={styles.muted}>{state.message}</div>
          ) : null}
        </div>
      </div>
      {live ? (
        <div
          className={`${styles.quality} ${styles[`q-${state.quality}`]}`}
          data-testid="call-quality"
          data-quality={state.quality}
        >
          <span className={styles.dot} aria-hidden="true" />
          {QUALITY_TEXT[state.quality]}
        </div>
      ) : null}
      {rt.status !== "open" && state.phase !== "ended" ? (
        <div className={styles.error} role="alert">
          Reconnecting to VEYA…
        </div>
      ) : null}
      <div className={styles.callActions}>
        {state.phase === "incoming" ? (
          <>
            <Button onClick={() => void answer()} data-testid="call-accept">
              Answer
            </Button>
            <Button variant="secondary" onClick={() => void decline()} data-testid="call-decline">
              Decline
            </Button>
          </>
        ) : state.phase === "ended" ? (
          <Button variant="secondary" onClick={dismiss} data-testid="call-dismiss">
            Close
          </Button>
        ) : (
          <>
            {live ? (
              <Button
                variant="secondary"
                onClick={toggleMute}
                aria-pressed={state.muted}
                data-testid="call-mute"
              >
                {state.muted ? "Unmute" : "Mute"}
              </Button>
            ) : null}
            <Button variant="secondary" onClick={() => void hangup()} data-testid="call-hangup">
              {state.phase === "outgoing" ? "Cancel" : "End call"}
            </Button>
          </>
        )}
      </div>
    </section>
  );
}
