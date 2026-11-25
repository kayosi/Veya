"use client";

import type { NotificationDto } from "@veya/shared";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { notificationsApi } from "@/lib/community-client";
import { describe } from "@/lib/notification-text";
import { useNotifications } from "@/lib/notifications";
import { Avatar } from "../Avatar";
import { Button } from "../Button";
import { RequireAuth } from "../identity/RequireAuth";
import { StatePanel } from "../StatePanel";
import styles from "./notifications.module.css";

const ago = (iso: string, now = Date.now()) => {
  const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 7 * 86400) return `${Math.floor(s / 86400)} d ago`;
  return new Date(iso).toLocaleDateString();
};

export function NotificationCenter() {
  return <RequireAuth>{() => <Center />}</RequireAuth>;
}

function Center() {
  const { set } = useNotifications();
  const [only, setOnly] = useState<"all" | "unread">("all");
  const [items, setItems] = useState<NotificationDto[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [more, setMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    async (next: string | null = null) => {
      try {
        const page = await notificationsApi.list({ unread: only === "unread", cursor: next });
        setItems((cur) =>
          next
            ? [...cur, ...page.items.filter((i) => !cur.some((c) => c.id === i.id))]
            : page.items,
        );
        setCursor(page.nextCursor);
        set(page.unread);
        setState("ready");
        setError(null);
      } catch {
        if (next) setError("We couldn't load more. Try again.");
        else setState("error");
      } finally {
        setMore(false);
      }
    },
    [only, set],
  );
  useEffect(() => {
    setState("loading");
    void load();
  }, [load]);

  const open = (n: NotificationDto) => {
    if (n.read) return;
    setItems((l) => l.map((x) => (x.id === n.id ? { ...x, read: true } : x)));
    notificationsApi
      .read(n.id)
      .then((r) => set(r.unread))
      .catch(() => undefined);
  };
  const readAll = async () => {
    try {
      await notificationsApi.readAll();
      set(0);
      setItems((l) => l.map((x) => ({ ...x, read: true })));
      if (only === "unread") setItems([]);
    } catch {
      setError("We couldn't mark everything as read. Try again.");
    }
  };
  const anyUnread = items.some((i) => !i.read);

  return (
    <div className={styles.page}>
      <div className={styles.head}>
        <h1>Notifications</h1>
        <Link href="/settings">Settings</Link>
      </div>
      <div className={styles.bar}>
        <div className={styles.tabs} role="toolbar" aria-label="Show">
          {(["all", "unread"] as const).map((t) => (
            <button
              key={t}
              type="button"
              aria-pressed={only === t}
              className={`${styles.tab} ${only === t ? styles.tabOn : ""}`}
              onClick={() => setOnly(t)}
            >
              {t === "all" ? "All" : "Unread"}
            </button>
          ))}
        </div>
        <Button variant="ghost" disabled={!anyUnread} onClick={() => void readAll()}>
          Mark all as read
        </Button>
      </div>
      {error ? (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      ) : null}
      {state === "loading" ? <StatePanel kind="loading" title="Loading…" /> : null}
      {state === "error" ? (
        <StatePanel
          kind="error"
          title="We couldn't load your notifications"
          description="Check your connection and try again."
          action={<Button onClick={() => void load()}>Try again</Button>}
        />
      ) : null}
      {state === "ready" && items.length === 0 ? (
        <StatePanel
          kind="empty"
          title={only === "unread" ? "You're all caught up" : "Nothing yet"}
          description={
            only === "unread"
              ? "No unread notifications."
              : "When people follow you, reply, mention you or invite you somewhere, you'll see it here."
          }
        />
      ) : null}
      {state === "ready" && items.length > 0 ? (
        <ul className={styles.list}>
          {items.map((n) => {
            const line = describe(n);
            return (
              <li key={n.id}>
                <Link
                  href={line.href}
                  className={`${styles.item} ${n.read ? "" : styles.unread}`}
                  onClick={() => open(n)}
                >
                  <Avatar name={n.actor?.displayName ?? "VEYA"} src={undefined} size="sm" />
                  <span className={styles.text}>
                    <span>{line.text}</span>
                    <span className={styles.when}>{ago(n.at)}</span>
                  </span>
                  {n.read ? null : <span className={styles.dot} role="img" aria-label="Unread" />}
                </Link>
              </li>
            );
          })}
        </ul>
      ) : null}
      {cursor ? (
        <Button
          variant="secondary"
          disabled={more}
          onClick={() => {
            setMore(true);
            void load(cursor);
          }}
        >
          {more ? "Loading…" : "Show older"}
        </Button>
      ) : null}
    </div>
  );
}
