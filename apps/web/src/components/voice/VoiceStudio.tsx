"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useAuth } from "@/lib/auth";
import { formatClock } from "@/lib/compare";
import { expressApi } from "@/lib/express-client";
import { IdentityError, idApi } from "@/lib/identity-client";
import { MAX_RECORD_SECONDS, useRecorder } from "@/lib/recorder";
import {
  type ModeInfo,
  type ProcessResult,
  type Recording,
  type SavedItem,
  VoiceError,
  voiceApi,
} from "@/lib/voice-client";
import { Button } from "../Button";
import { StatePanel } from "../StatePanel";
import { ComparePlayer, type Variant } from "./ComparePlayer";
import { ModeControls, type ParamValues } from "./ModeControls";
import { SavedList } from "./SavedList";
import styles from "./VoiceStudio.module.css";

type Step = "intro" | "preparing" | "review" | "processing" | "result" | "kept";
type Engine = "checking" | "up" | "down";

/** Messages for the engine's stable error codes. Never show raw server text for unexpected errors. */
function friendly(err: unknown): string {
  if (err instanceof VoiceError) {
    if (err.kind === "network") return "We can't reach the voice engine. Is it running?";
    if (err.kind === "timeout") return "That took too long. Try a shorter recording.";
    if (err.kind === "api") return err.message; // engine messages are written for people
  }
  return "Something went wrong. Please try again.";
}

export function VoiceStudio() {
  const { status, setMe } = useAuth();
  const signedIn = status === "signedIn";
  const recorder = useRecorder();
  const [engine, setEngine] = useState<Engine>("checking");
  const [modes, setModes] = useState<ModeInfo[]>([]);
  const [step, setStep] = useState<Step>("intro");
  const [recording, setRecording] = useState<Recording | null>(null);
  const [modeId, setModeId] = useState("melodic");
  const [params, setParams] = useState<Record<string, ParamValues>>({});
  const [result, setResult] = useState<ProcessResult | null>(null);
  const [active, setActive] = useState("original");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [updating, setUpdating] = useState(false);
  const [saved, setSaved] = useState<SavedItem[]>([]);
  const headingRef = useRef<HTMLHeadingElement>(null);

  const refreshSaved = useCallback(async () => {
    try {
      setSaved(await voiceApi.listSaved());
    } catch {
      /* the saved list is a convenience; the main flow still works */
    }
  }, []);

  const connect = useCallback(async () => {
    setEngine("checking");
    try {
      await voiceApi.health();
      setModes(await voiceApi.modes());
      setEngine("up");
      void refreshSaved();
    } catch {
      setEngine("down");
    }
  }, [refreshSaved]);

  useEffect(() => void connect(), [connect]);

  // "Use this style" from a post: preset the mode and settings the author chose to share. Only the style
  // is applied; the person still records their own voice.
  useEffect(() => {
    if (modes.length === 0) return;
    const id = new URLSearchParams(window.location.search).get("style");
    if (!id || !/^[0-9a-f-]{36}$/.test(id)) return;
    let stop = false;
    void expressApi
      .style(id)
      .then(({ style }) => {
        if (stop || !modes.some((m) => m.id === style.mode)) return;
        setModeId(style.mode);
        setParams((p) => ({ ...p, [style.mode]: style.params as ParamValues }));
        setNotice("Style applied from the post. Record your own voice to try it.");
      })
      .catch(() => setNotice("That style isn't available any more. Pick any style you like."));
    return () => {
      stop = true;
    };
  }, [modes]);

  // Move focus to the new step's heading so screen-reader and keyboard users land in the right place.
  // biome-ignore lint/correctness/useExhaustiveDependencies: run when the step changes
  useEffect(() => headingRef.current?.focus(), [step]);

  const mode = modes.find((m) => m.id === modeId);
  const values: ParamValues = mode
    ? {
        ...Object.fromEntries(mode.params.map((p) => [p.name, p.default])),
        ...(params[modeId] ?? {}),
      }
    : {};

  const handleBlob = useCallback(
    async (blob: Blob, name: string) => {
      setError(null);
      setNotice(null);
      setStep("preparing");
      try {
        setRecording(await voiceApi.upload(blob, name));
        setActive("original");
        setStep("review");
      } catch (e) {
        setError(friendly(e));
        setStep("intro");
        recorder.reset();
      }
    },
    [recorder.reset],
  );

  // A finished recording goes straight to the engine.
  useEffect(() => {
    if (recorder.state.status === "done") void handleBlob(recorder.state.blob, "recording");
  }, [recorder.state, handleBlob]);

  async function run(nextValues: ParamValues = values) {
    if (!recording) return;
    setError(null);
    // From the result screen, keep the player mounted (and your place) while we re-process.
    if (step === "result") {
      setUpdating(true);
      setNotice("Updating…");
    } else setStep("processing");
    try {
      const res = await voiceApi.process(recording.id, modeId, nextValues);
      setResult(res);
      setActive("processed");
      setStep("result");
      const g = res.metrics.guard;
      setNotice(g?.softened ? "We eased the effect a little so your words stay clear." : null);
    } catch (e) {
      setError(friendly(e));
      setNotice(null);
      setStep(result ? "result" : "review");
    } finally {
      setUpdating(false);
    }
  }

  async function setAsIntro(id: string) {
    try {
      const r = await idApi.importVoiceIntro(id);
      setMe(r.user);
      setNotice("Set as your voice introduction. You can change or remove it in your account.");
    } catch (e) {
      setError(e instanceof IdentityError ? e.message : friendly(e));
    }
  }

  async function keepOriginal() {
    if (!recording) return;
    setStep("processing");
    try {
      const res = await voiceApi.process(recording.id, "natural", {});
      await voiceApi.save(recording.id, res.resultId);
      await refreshSaved();
      setNotice("Saved your original voice.");
      setStep("kept");
    } catch (e) {
      setError(friendly(e));
      setStep("review");
    }
  }

  async function keep() {
    if (!recording || !result) return;
    try {
      await voiceApi.save(recording.id, result.resultId);
      await refreshSaved();
      setNotice("Saved. Your original recording is not kept.");
      void voiceApi.deleteRecording(recording.id).catch(() => undefined);
      setStep("kept");
    } catch (e) {
      setError(friendly(e));
    }
  }

  async function reject() {
    if (!recording || !result) return;
    void voiceApi.reject(recording.id, result.resultId).catch(() => undefined);
    setResult(null);
    setActive("original");
    setNotice("No problem — your original is untouched.");
    setStep("review");
  }

  function startOver() {
    if (recording) void voiceApi.deleteRecording(recording.id).catch(() => undefined);
    setRecording(null);
    setResult(null);
    setNotice(null);
    setError(null);
    recorder.reset();
    setStep("intro");
  }

  async function removeSaved(id: string) {
    await voiceApi.deleteSaved(id).catch(() => undefined);
    void refreshSaved();
  }

  if (engine === "checking") return <StatePanel kind="loading" title="Getting things ready…" />;
  if (engine === "down")
    return (
      <StatePanel
        kind="error"
        title="Can't reach the voice engine"
        description="Start it with `pnpm voice:dev`, then try again."
        action={
          <Button variant="secondary" onClick={() => void connect()}>
            Try again
          </Button>
        }
      />
    );

  const rec = recorder.state;
  const original: Variant | null = recording
    ? { id: "original", label: "Original", sources: recording.audio, kind: "natural" }
    : null;
  const processed: Variant | null = result
    ? {
        id: "processed",
        label: modes.find((m) => m.id === result.mode)?.label ?? "Musical",
        sources: result.audio,
        kind: "musical",
      }
    : null;

  return (
    <div className={styles.studio}>
      <header className={styles.intro}>
        <p className={styles.eyebrow}>Prototype</p>
        <h1 ref={headingRef} tabIndex={-1} className={styles.title}>
          {step === "intro" && "Say something"}
          {step === "preparing" && "Getting your voice ready"}
          {step === "review" && "How should it sound?"}
          {step === "processing" && "Making it musical"}
          {step === "result" && "Hear the difference"}
          {step === "kept" && "Kept"}
        </h1>
      </header>

      <div role="status" aria-live="polite" className={styles.notice}>
        {notice}
      </div>
      {error ? (
        <div role="alert" className={styles.error}>
          {error}
        </div>
      ) : null}

      {step === "intro" && (
        <section className={styles.card} aria-label="Record">
          {rec.status === "recording" ? (
            <>
              <p className={styles.timer} aria-live="off">
                <span className={styles.dot} aria-hidden="true" /> {formatClock(rec.seconds)}
                <span className={styles.limit}> / {formatClock(MAX_RECORD_SECONDS)}</span>
              </p>
              <Button size="lg" block onClick={recorder.stop}>
                Stop
              </Button>
            </>
          ) : (
            <>
              <p className={styles.help}>
                Record a short message in your own words. You'll hear it back first — nothing is
                changed unless you choose.
              </p>
              <Button
                size="lg"
                block
                loading={rec.status === "requesting"}
                onClick={() => void recorder.start()}
              >
                {rec.status === "requesting" ? "Waiting for your microphone" : "Record"}
              </Button>
              {rec.status === "error" ? (
                <p role="alert" className={styles.inlineError}>
                  {rec.message}
                </p>
              ) : null}
              <label className={styles.upload}>
                <span>or upload a recording</span>
                <input
                  type="file"
                  accept="audio/*"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void handleBlob(f, f.name);
                    e.target.value = "";
                  }}
                />
              </label>
            </>
          )}
          <p className={styles.privacy}>
            Your recording is processed on this computer and deleted after an hour unless you keep
            it. Nothing is sent to other services.
          </p>
        </section>
      )}

      {step === "preparing" && <StatePanel kind="loading" title="Listening to your recording…" />}

      {step === "review" && recording && original && mode && (
        <section className={styles.card} aria-label="Choose a style">
          <ComparePlayer
            variants={[original]}
            activeId="original"
            onActiveChange={() => undefined}
          />
          <fieldset className={styles.styles}>
            <legend className={styles.legend}>Sound</legend>
            {modes.map((m) => (
              <label key={m.id} className={styles.style}>
                <input
                  type="radio"
                  name="style"
                  className={styles.styleRadio}
                  checked={modeId === m.id}
                  onChange={() => setModeId(m.id)}
                />
                <span className={styles.styleFace}>
                  <strong>{m.label}</strong>
                  <span>{m.description}</span>
                </span>
              </label>
            ))}
          </fieldset>
          <ModeControls
            mode={mode}
            values={values}
            onChange={(n, v) =>
              setParams((p) => ({ ...p, [modeId]: { ...(p[modeId] ?? {}), [n]: v } }))
            }
          />
          <div className={styles.actions}>
            {mode.processed ? (
              <Button size="lg" block onClick={() => void run()}>
                Make it musical
              </Button>
            ) : (
              <Button size="lg" block onClick={() => void keepOriginal()}>
                Keep as is
              </Button>
            )}
            <Button variant="ghost" onClick={startOver}>
              Record again
            </Button>
          </div>
        </section>
      )}

      {step === "processing" && (
        <StatePanel
          kind="loading"
          title="Working on your voice…"
          description="Usually a few seconds."
        />
      )}

      {step === "result" && original && processed && mode && (
        <section className={styles.card} aria-label="Compare">
          <ComparePlayer
            variants={[original, processed]}
            activeId={active}
            onActiveChange={setActive}
          />
          <ModeControls
            mode={mode}
            values={result?.params ?? values}
            disabled={updating}
            onChange={(n, v) => {
              const next = { ...(result?.params ?? values), [n]: v };
              setParams((p) => ({ ...p, [modeId]: next }));
              void run(next);
            }}
          />
          <div className={styles.actions}>
            <Button size="lg" block onClick={() => void keep()}>
              Keep this
            </Button>
            <Button variant="secondary" block onClick={() => void reject()}>
              Not for me
            </Button>
            <Button variant="ghost" onClick={startOver}>
              Start over
            </Button>
          </div>
        </section>
      )}

      {step === "kept" && (
        <section className={styles.card} aria-label="Kept">
          <Button size="lg" block onClick={startOver}>
            Record another
          </Button>
        </section>
      )}

      <SavedList
        items={saved}
        onDelete={(id) => void removeSaved(id)}
        onUseAsIntro={signedIn ? (id) => void setAsIntro(id) : undefined}
      />
    </div>
  );
}
