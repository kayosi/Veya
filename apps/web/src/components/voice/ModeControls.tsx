"use client";

import { useId } from "react";
import type { ModeInfo, ParamSpec } from "@/lib/voice-client";
import styles from "./ModeControls.module.css";

export type ParamValues = Record<string, number | string | boolean>;

/** Friendlier wording for the controls every style shares. Everything else uses the engine's own labels. */
const LABELS: Record<string, { label: string; low?: string; high?: string }> = {
  intensity: { label: "How musical?", low: "A little", high: "A lot" },
};

function Slider({
  spec,
  value,
  onCommit,
}: {
  spec: ParamSpec;
  value: number;
  onCommit: (v: number) => void;
}) {
  const id = useId();
  const text = LABELS[spec.name] ?? { label: spec.label };
  return (
    <div className={styles.control}>
      <label htmlFor={id} className={styles.label}>
        {text.label}
      </label>
      <input
        id={id}
        type="range"
        className={styles.range}
        min={spec.min ?? 0}
        max={spec.max ?? 1}
        step={0.05}
        defaultValue={value}
        key={value /* re-sync when the engine softens the value */}
        // Commit on release so we re-process once, not on every pixel of drag.
        onPointerUp={(e) => onCommit(Number((e.target as HTMLInputElement).value))}
        onKeyUp={(e) => onCommit(Number((e.target as HTMLInputElement).value))}
        onBlur={(e) => {
          if (Number(e.target.value) !== value) onCommit(Number(e.target.value));
        }}
      />
      {text.low ? (
        <div className={styles.ends} aria-hidden="true">
          <span>{text.low}</span>
          <span>{text.high}</span>
        </div>
      ) : null}
    </div>
  );
}

function Choice({
  spec,
  value,
  onChange,
}: {
  spec: ParamSpec;
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <fieldset className={styles.choice}>
      <legend className={styles.label}>{spec.label}</legend>
      <div className={styles.segments}>
        {spec.choices?.map((c) => (
          <label key={c.value} className={styles.segment}>
            <input
              type="radio"
              name={`param-${spec.name}`}
              checked={value === c.value}
              onChange={() => onChange(c.value)}
              className={styles.radio}
            />
            <span className={styles.segmentFace}>{c.label}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** Builds the controls for any style from the engine's own parameter list — new styles need no UI changes. */
export function ModeControls({
  mode,
  values,
  onChange,
  disabled,
}: {
  mode: ModeInfo;
  values: ParamValues;
  onChange: (name: string, value: number | string | boolean) => void;
  disabled?: boolean;
}) {
  if (mode.params.length === 0) return null;
  return (
    <fieldset className={styles.group} disabled={disabled}>
      <legend className={styles.srOnly}>{mode.label} settings</legend>
      {mode.params.map((spec) => {
        const value = values[spec.name] ?? spec.default;
        if (spec.kind === "slider")
          return (
            <Slider
              key={spec.name}
              spec={spec}
              value={Number(value)}
              onCommit={(v) => onChange(spec.name, v)}
            />
          );
        if (spec.kind === "choice")
          return (
            <Choice
              key={spec.name}
              spec={spec}
              value={String(value)}
              onChange={(v) => onChange(spec.name, v)}
            />
          );
        return (
          <label key={spec.name} className={styles.toggle}>
            <input
              type="checkbox"
              checked={Boolean(value)}
              onChange={(e) => onChange(spec.name, e.target.checked)}
            />
            <span>{spec.label}</span>
          </label>
        );
      })}
    </fieldset>
  );
}
