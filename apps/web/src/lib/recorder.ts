"use client";

import { useCallback, useEffect, useRef, useState } from "react";

export const MAX_RECORD_SECONDS = 60;

/** Browsers differ: Chrome/Firefox record webm/ogg Opus; Safari records mp4/AAC. Pick the first supported. */
const CANDIDATE_TYPES = [
  "audio/webm;codecs=opus",
  "audio/mp4",
  "audio/ogg;codecs=opus",
  "audio/webm",
];

export function pickMimeType(isSupported: (t: string) => boolean): string | undefined {
  return CANDIDATE_TYPES.find((t) => isSupported(t));
}

export type RecorderState =
  | { status: "idle" }
  | { status: "requesting" }
  | { status: "recording"; seconds: number }
  | { status: "done"; blob: Blob }
  | { status: "error"; message: string };

/** Turns the DOM's cryptic microphone errors into messages a person can act on. */
export function describeMicError(
  err: unknown,
  purpose: "recording" | "call" = "recording",
): string {
  // Not `instanceof DOMException`: the name is what browsers agree on.
  const name =
    typeof err === "object" && err !== null && "name" in err
      ? String((err as { name: unknown }).name)
      : "";
  switch (name) {
    case "NotAllowedError":
    case "SecurityError":
      return "Microphone access is blocked. Allow it in your browser's site settings, then try again.";
    case "NotFoundError":
    case "OverconstrainedError":
      return purpose === "call"
        ? "We couldn't find a microphone. Plug one in and try again."
        : "We couldn't find a microphone. Plug one in, or upload a recording instead.";
    case "NotReadableError":
      return "Your microphone is being used by another app. Close it and try again.";
    default:
      return purpose === "call"
        ? "We couldn't start your microphone, so the call can't start."
        : "We couldn't start recording. You can upload a recording instead.";
  }
}

export function useRecorder(maxSeconds: number = MAX_RECORD_SECONDS) {
  const [state, setState] = useState<RecorderState>({ status: "idle" });
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<number | null>(null);

  const cleanup = useCallback(() => {
    if (timerRef.current) window.clearInterval(timerRef.current);
    timerRef.current = null;
    for (const track of streamRef.current?.getTracks() ?? []) track.stop();
    streamRef.current = null;
  }, []);

  useEffect(() => cleanup, [cleanup]);

  const stop = useCallback(() => {
    const r = recorderRef.current;
    if (r && r.state !== "inactive") r.stop();
  }, []);

  const start = useCallback(async () => {
    if (typeof MediaRecorder === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      setState({
        status: "error",
        message: "This browser can't record audio. Try uploading a recording instead.",
      });
      return;
    }
    setState({ status: "requesting" });
    try {
      // Speech settings: echo/noise suppression help phone mics; keep it mono.
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 },
      });
      streamRef.current = stream;
      const mimeType = pickMimeType((t) => MediaRecorder.isTypeSupported(t));
      const rec = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
      recorderRef.current = rec;
      chunksRef.current = [];
      rec.ondataavailable = (e) => {
        if (e.data.size > 0) chunksRef.current.push(e.data);
      };
      rec.onstop = () => {
        cleanup();
        const blob = new Blob(chunksRef.current, {
          type: rec.mimeType || mimeType || "audio/webm",
        });
        setState(
          blob.size > 0
            ? { status: "done", blob }
            : { status: "error", message: "That recording was empty. Please try again." },
        );
      };
      rec.onerror = () => {
        cleanup();
        setState({ status: "error", message: "Recording stopped unexpectedly. Please try again." });
      };
      rec.start(250);
      const startedAt = Date.now();
      setState({ status: "recording", seconds: 0 });
      timerRef.current = window.setInterval(() => {
        const seconds = (Date.now() - startedAt) / 1000;
        if (seconds >= maxSeconds) stop();
        else setState({ status: "recording", seconds });
      }, 200);
    } catch (err) {
      cleanup();
      setState({ status: "error", message: describeMicError(err) });
    }
  }, [cleanup, stop, maxSeconds]);

  const reset = useCallback(() => {
    cleanup();
    setState({ status: "idle" });
  }, [cleanup]);

  return { state, start, stop, reset };
}
