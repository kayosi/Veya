"use client";

import { useEffect, useState } from "react";
import { pushApi } from "@/lib/community-client";
import { Button } from "../Button";
import styles from "../community/community.module.css";

const b64 = (s: string) => {
  const pad = "=".repeat((4 - (s.length % 4)) % 4);
  const raw = atob((s + pad).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
};

type State = "checking" | "off-server" | "unsupported" | "blocked" | "off" | "on";

/**
 * Opt-in push. Shown only when the server has push keys configured and the browser supports it.
 * Pushes carry no content: the device is told "something new", nothing more.
 */
export function PushToggle() {
  const [state, setState] = useState<State>("checking");
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const cfg = await pushApi.config();
        if (!live) return;
        if (!cfg.enabled || !cfg.publicKey) return setState("off-server");
        if (
          !("serviceWorker" in navigator) ||
          !("PushManager" in window) ||
          !("Notification" in window)
        )
          return setState("unsupported");
        setKey(cfg.publicKey);
        if (Notification.permission === "denied") return setState("blocked");
        const reg = await navigator.serviceWorker.getRegistration("/sw.js");
        const sub = await reg?.pushManager.getSubscription();
        setState(sub ? "on" : "off");
      } catch {
        if (live) setState("off-server");
      }
    })();
    return () => {
      live = false;
    };
  }, []);

  if (state === "checking" || state === "off-server" || state === "unsupported") return null;

  const enable = async () => {
    setBusy(true);
    setError(null);
    try {
      const perm = await Notification.requestPermission();
      if (perm !== "granted") {
        setState(perm === "denied" ? "blocked" : "off");
        return;
      }
      const reg = await navigator.serviceWorker.register("/sw.js");
      await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: b64(key),
      });
      await pushApi.subscribe(sub.toJSON());
      setState("on");
    } catch {
      setError("We couldn't turn on push notifications on this device.");
    } finally {
      setBusy(false);
    }
  };
  const disable = async () => {
    setBusy(true);
    setError(null);
    try {
      const reg = await navigator.serviceWorker.getRegistration("/sw.js");
      const sub = await reg?.pushManager.getSubscription();
      if (sub) {
        await pushApi.unsubscribe(sub.endpoint).catch(() => undefined);
        await sub.unsubscribe();
      }
      setState("off");
    } catch {
      setError("We couldn't turn off push notifications on this device.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={styles.form}>
      <strong>Push notifications on this device</strong>
      <span className={styles.muted}>
        {state === "blocked"
          ? "Notifications are blocked in your browser settings for VEYA."
          : "A short alert that something new is waiting. It never includes names or message text."}
      </span>
      {state === "on" ? (
        <Button variant="secondary" disabled={busy} onClick={() => void disable()}>
          Turn off on this device
        </Button>
      ) : state === "off" ? (
        <Button variant="secondary" disabled={busy} onClick={() => void enable()}>
          Turn on
        </Button>
      ) : null}
      {error ? (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      ) : null}
    </div>
  );
}
