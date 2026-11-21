"use client";

import type { ServerEvent } from "@veya/shared";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { API_URL } from "./api-client";
import { useAuth } from "./auth";

export type RealtimeStatus = "off" | "connecting" | "open" | "reconnecting";
type Handler = (e: ServerEvent) => void;

interface RealtimeValue {
  status: RealtimeStatus;
  /** Returns an unsubscribe function. */
  subscribe: (h: Handler) => () => void;
  /** false if the socket isn't open (the caller decides what that means). */
  send: (frame: unknown) => boolean;
}
const Ctx = createContext<RealtimeValue | null>(null);

export const wsUrl = (apiUrl: string): string => `${apiUrl.replace(/^http/, "ws")}/v1/realtime`;
/** 0.5 s, 1 s, 2 s … capped at 15 s, with jitter so a server restart doesn't get a stampede. */
export const backoffMs = (attempt: number, rand = Math.random()): number =>
  Math.min(15_000, 500 * 2 ** attempt) * (0.7 + rand * 0.6);

/**
 * One WebSocket per tab while signed in. It carries notifications only: everything that matters is
 * stored by the API, so after a drop the screens simply reload what they show.
 */
export function RealtimeProvider({ children }: { children: ReactNode }) {
  const { status: auth, me } = useAuth();
  const enabled = auth === "signedIn" && Boolean(me?.emailVerified);
  const [status, setStatus] = useState<RealtimeStatus>("off");
  const handlers = useRef(new Set<Handler>());
  const socket = useRef<WebSocket | null>(null);

  useEffect(() => {
    if (!enabled) {
      setStatus("off");
      return;
    }
    let stopped = false;
    let attempt = 0;
    let timer: number | undefined;
    const open = () => {
      setStatus(attempt === 0 ? "connecting" : "reconnecting");
      const ws = new WebSocket(wsUrl(API_URL));
      socket.current = ws;
      ws.onopen = () => {
        attempt = 0;
        setStatus("open");
      };
      ws.onmessage = (m) => {
        try {
          const e = JSON.parse(String(m.data)) as ServerEvent;
          for (const h of [...handlers.current]) h(e);
        } catch {
          /* ignore malformed frames */
        }
      };
      ws.onclose = (ev) => {
        if (socket.current === ws) socket.current = null;
        if (stopped || ev.code === 4001) return;
        setStatus("reconnecting");
        timer = window.setTimeout(open, backoffMs(attempt++));
      };
    };
    open();
    const ping = window.setInterval(() => {
      if (socket.current?.readyState === WebSocket.OPEN) socket.current.send('{"type":"ping"}');
    }, 25_000);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      window.clearInterval(ping);
      socket.current?.close();
      socket.current = null;
    };
  }, [enabled]);

  const subscribe = useCallback((h: Handler) => {
    handlers.current.add(h);
    return () => {
      handlers.current.delete(h);
    };
  }, []);
  const send = useCallback((frame: unknown) => {
    const ws = socket.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    ws.send(JSON.stringify(frame));
    return true;
  }, []);
  const value = useMemo(() => ({ status, subscribe, send }), [status, subscribe, send]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useRealtime(): RealtimeValue {
  const v = useContext(Ctx);
  if (!v) throw new Error("useRealtime must be used inside RealtimeProvider");
  return v;
}

/** Subscribe for the lifetime of a component. */
export function useRealtimeEvents(handler: Handler): void {
  const { subscribe } = useRealtime();
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => subscribe((e) => ref.current(e)), [subscribe]);
}
