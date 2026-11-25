"use client";

import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { useAuth } from "./auth";
import { notificationsApi } from "./community-client";
import { useRealtimeEvents } from "./realtime";

interface Value {
  unread: number;
  /** Re-reads the count from the server (after the centre marks things read, or on focus). */
  refresh: () => void;
  set: (n: number) => void;
}
const Ctx = createContext<Value>({ unread: 0, refresh: () => undefined, set: () => undefined });
export const useNotifications = () => useContext(Ctx);

/** Keeps the bell's unread count right: live over the WebSocket, and re-checked on focus and sign-in. */
export function NotificationsProvider({ children }: { children: ReactNode }) {
  const { status, me } = useAuth();
  const [unread, setUnread] = useState(0);
  const on = status === "signedIn" && Boolean(me?.emailVerified);

  const refresh = useCallback(() => {
    if (!on) return;
    notificationsApi
      .unread()
      .then((r) => setUnread(r.unread))
      .catch(() => undefined);
  }, [on]);

  useEffect(() => {
    if (!on) return setUnread(0);
    refresh();
    const onFocus = () => refresh();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [on, refresh]);
  useRealtimeEvents((e) => {
    if (e.type === "notification.new") setUnread(e.unread);
  });
  const value = useMemo(() => ({ unread, refresh, set: setUnread }), [unread, refresh]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
