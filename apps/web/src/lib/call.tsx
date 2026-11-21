"use client";

import type { CallDto, CallEndReason, ServerEvent, SignalData } from "@veya/shared";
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
import { IdentityError } from "./identity-client";
import { useRealtime, useRealtimeEvents } from "./realtime";
import { describeMicError } from "./recorder";
import { talkApi } from "./talk-client";

export type CallPhase =
  | "idle"
  | "requesting-mic"
  | "outgoing" // ringing on their side
  | "incoming" // ringing on ours
  | "connecting"
  | "connected"
  | "reconnecting"
  | "ended";
export type Quality = "unknown" | "good" | "fair" | "poor";

export interface CallUi {
  phase: CallPhase;
  call: CallDto | null;
  muted: boolean;
  quality: Quality;
  seconds: number;
  /** Plain-language note shown under the status (errors, "they're reconnecting"). */
  message: string | null;
  remoteStream: MediaStream | null;
}
const IDLE: CallUi = {
  phase: "idle",
  call: null,
  muted: false,
  quality: "unknown",
  seconds: 0,
  message: null,
  remoteStream: null,
};

/** Quality from what the browser measured: round-trip time (s), packet loss (0–1), jitter (s). */
export function classifyQuality(m: {
  rtt?: number | null;
  loss?: number | null;
  jitter?: number | null;
}): Quality {
  const { rtt, loss, jitter } = m;
  if (rtt == null && loss == null && jitter == null) return "unknown";
  if ((rtt ?? 0) > 0.4 || (loss ?? 0) > 0.1 || (jitter ?? 0) > 0.08) return "poor";
  if ((rtt ?? 0) > 0.2 || (loss ?? 0) > 0.03 || (jitter ?? 0) > 0.03) return "fair";
  return "good";
}

export function endMessage(
  reason: CallEndReason,
  direction: "incoming" | "outgoing" | null,
  name: string,
): string {
  switch (reason) {
    case "completed":
      return "Call ended.";
    case "declined":
      return direction === "outgoing" ? `${name} couldn't take the call.` : "Call declined.";
    case "cancelled":
      return direction === "incoming" ? `${name} stopped calling.` : "Call cancelled.";
    case "missed":
      return direction === "outgoing" ? `${name} didn't pick up.` : "Missed call.";
    case "busy":
      return `${name} is on another call.`;
    case "network":
      return "The call dropped because the connection was lost.";
    default:
      return "The call couldn't continue.";
  }
}

const getMic = async (): Promise<MediaStream> =>
  navigator.mediaDevices.getUserMedia({
    audio: {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
      channelCount: 1,
    },
  });

const RESTART_AFTER_DISCONNECT_MS = 4_000;
const GIVE_UP_MS = 30_000;

interface CallApi {
  state: CallUi;
  start: (conversationId: string) => Promise<void>;
  answer: () => Promise<void>;
  decline: () => Promise<void>;
  hangup: () => Promise<void>;
  toggleMute: () => void;
  dismiss: () => void;
}
const Ctx = createContext<CallApi | null>(null);

export function CallProvider({ children }: { children: ReactNode }) {
  const rt = useRealtime();
  const [state, setState] = useState<CallUi>(IDLE);
  const stateRef = useRef(state);
  stateRef.current = state;
  const patch = useCallback((p: Partial<CallUi>) => setState((s) => ({ ...s, ...p })), []);

  const pc = useRef<RTCPeerConnection | null>(null);
  const local = useRef<MediaStream | null>(null);
  const cur = useRef<{ id: string; role: "caller" | "callee" } | null>(null);
  const queue = useRef<SignalData[]>([]);
  const pendingIce = useRef<RTCIceCandidateInit[]>([]);
  const connectedOnce = useRef(false);
  const timers = useRef<{ restart?: number; giveUp?: number; stats?: number; tick?: number }>({});
  const lastStats = useRef<{ lost: number; received: number } | null>(null);

  const sendFrame = useCallback((f: unknown) => rt.send(f), [rt]);

  const clearTimers = useCallback(() => {
    for (const k of Object.keys(timers.current) as (keyof typeof timers.current)[]) {
      window.clearTimeout(timers.current[k]);
      window.clearInterval(timers.current[k]);
      delete timers.current[k];
    }
  }, []);
  const teardown = useCallback(() => {
    clearTimers();
    for (const t of local.current?.getTracks() ?? []) t.stop();
    local.current = null;
    if (pc.current) {
      pc.current.onicecandidate = null;
      pc.current.ontrack = null;
      pc.current.oniceconnectionstatechange = null;
      pc.current.close();
    }
    pc.current = null;
    cur.current = null;
    queue.current = [];
    pendingIce.current = [];
    connectedOnce.current = false;
    lastStats.current = null;
  }, [clearTimers]);
  useEffect(() => teardown, [teardown]);

  const finish = useCallback(
    (message: string) => {
      teardown();
      setState((s) => ({ ...IDLE, phase: "ended", call: s.call, message }));
    },
    [teardown],
  );

  const pollStats = useCallback(async () => {
    const conn = pc.current;
    if (!conn) return;
    const report = await conn.getStats();
    let rtt: number | null = null;
    let jitter: number | null = null;
    let loss: number | null = null;
    report.forEach((r) => {
      if (
        r.type === "candidate-pair" &&
        r.state === "succeeded" &&
        r.nominated &&
        typeof r.currentRoundTripTime === "number"
      )
        rtt = r.currentRoundTripTime;
      if (r.type === "inbound-rtp" && r.kind === "audio") {
        jitter = typeof r.jitter === "number" ? r.jitter : null;
        const prev = lastStats.current;
        const dl = r.packetsLost - (prev?.lost ?? 0);
        const dr = r.packetsReceived - (prev?.received ?? 0);
        if (dl + dr > 0) loss = Math.max(0, dl) / (dl + dr);
        lastStats.current = { lost: r.packetsLost, received: r.packetsReceived };
      }
    });
    patch({ quality: classifyQuality({ rtt, loss, jitter }) });
  }, [patch]);

  const restartIce = useCallback(async () => {
    const conn = pc.current;
    const c = cur.current;
    if (!conn || !c || c.role !== "caller") return;
    try {
      const offer = await conn.createOffer({ iceRestart: true });
      await conn.setLocalDescription(offer);
      sendFrame({ type: "call.signal", callId: c.id, data: { kind: "offer", sdp: offer.sdp } });
    } catch {
      /* the give-up timer ends the call if this never recovers */
    }
  }, [sendFrame]);

  const hangupRef = useRef<() => Promise<void>>(async () => undefined);

  const makePeer = useCallback(async () => {
    let iceServers: RTCIceServer[] = [];
    try {
      iceServers = (await talkApi.iceServers()).iceServers;
    } catch {
      /* no STUN/TURN: host candidates only (same network) */
    }
    const conn = new RTCPeerConnection({ iceServers });
    pc.current = conn;
    for (const t of local.current?.getTracks() ?? [])
      conn.addTrack(t, local.current as MediaStream);
    conn.onicecandidate = (e) => {
      const c = cur.current;
      if (e.candidate && c)
        sendFrame({
          type: "call.signal",
          callId: c.id,
          data: {
            kind: "ice",
            candidate: e.candidate.candidate,
            sdpMid: e.candidate.sdpMid,
            sdpMLineIndex: e.candidate.sdpMLineIndex,
          },
        });
    };
    conn.ontrack = (e) => patch({ remoteStream: e.streams[0] ?? new MediaStream([e.track]) });
    conn.oniceconnectionstatechange = () => {
      const c = cur.current;
      if (!c) return;
      const s = conn.iceConnectionState;
      if (s === "connected" || s === "completed") {
        window.clearTimeout(timers.current.restart);
        window.clearTimeout(timers.current.giveUp);
        sendFrame({
          type: connectedOnce.current ? "call.reconnected" : "call.connected",
          callId: c.id,
        });
        connectedOnce.current = true;
        patch({ phase: "connected", message: null });
        if (!timers.current.stats)
          timers.current.stats = window.setInterval(() => void pollStats(), 2000);
        if (!timers.current.tick) {
          const t0 = Date.now();
          timers.current.tick = window.setInterval(
            () => patch({ seconds: Math.floor((Date.now() - t0) / 1000) }),
            1000,
          );
        }
      } else if (s === "disconnected" || s === "failed") {
        if (!connectedOnce.current && s === "disconnected") return; // still negotiating
        patch({ phase: "reconnecting", message: "Reconnecting…", quality: "poor" });
        sendFrame({ type: "call.reconnecting", callId: c.id });
        window.clearTimeout(timers.current.restart);
        timers.current.restart = window.setTimeout(
          () => {
            if (c.role === "caller") void restartIce();
            else sendFrame({ type: "call.signal", callId: c.id, data: { kind: "restart" } });
          },
          s === "failed" ? 0 : RESTART_AFTER_DISCONNECT_MS,
        );
        if (!timers.current.giveUp)
          timers.current.giveUp = window.setTimeout(() => void hangupRef.current(), GIVE_UP_MS);
      }
    };
    return conn;
  }, [patch, pollStats, restartIce, sendFrame]);

  const applySignal = useCallback(
    async (data: SignalData) => {
      const conn = pc.current;
      const c = cur.current;
      if (!conn || !c) {
        queue.current.push(data);
        return;
      }
      const drainIce = async () => {
        for (const cand of pendingIce.current.splice(0))
          await conn.addIceCandidate(cand).catch(() => undefined);
      };
      try {
        if (data.kind === "offer") {
          await conn.setRemoteDescription({ type: "offer", sdp: data.sdp });
          await drainIce();
          const answer = await conn.createAnswer();
          await conn.setLocalDescription(answer);
          sendFrame({
            type: "call.signal",
            callId: c.id,
            data: { kind: "answer", sdp: answer.sdp },
          });
        } else if (data.kind === "answer") {
          await conn.setRemoteDescription({ type: "answer", sdp: data.sdp });
          await drainIce();
        } else if (data.kind === "ice") {
          const init: RTCIceCandidateInit = {
            candidate: data.candidate,
            sdpMid: data.sdpMid ?? null,
            sdpMLineIndex: data.sdpMLineIndex ?? null,
          };
          if (conn.remoteDescription) await conn.addIceCandidate(init).catch(() => undefined);
          else pendingIce.current.push(init);
        } else if (data.kind === "restart") {
          await restartIce();
        }
      } catch {
        /* a bad signal must not kill the call; ICE state decides */
      }
    },
    [restartIce, sendFrame],
  );

  const start = useCallback(
    async (conversationId: string) => {
      if (!["idle", "ended"].includes(stateRef.current.phase)) return;
      setState({ ...IDLE, phase: "requesting-mic" });
      try {
        local.current = await getMic();
      } catch (err) {
        finish(describeMicError(err, "call"));
        return;
      }
      try {
        const { call } = await talkApi.startCall(conversationId);
        cur.current = { id: call.id, role: "caller" };
        setState({ ...IDLE, phase: "outgoing", call });
      } catch (err) {
        finish(err instanceof IdentityError ? err.message : "We couldn't start the call.");
      }
    },
    [finish],
  );

  const answer = useCallback(async () => {
    const call = stateRef.current.call;
    if (stateRef.current.phase !== "incoming" || !call) return;
    patch({ phase: "requesting-mic" });
    try {
      local.current = await getMic();
    } catch (err) {
      await talkApi.declineCall(call.id).catch(() => undefined);
      finish(describeMicError(err, "call"));
      return;
    }
    try {
      cur.current = { id: call.id, role: "callee" };
      await talkApi.acceptCall(call.id);
      patch({ phase: "connecting" });
      await makePeer();
      for (const s of queue.current.splice(0)) await applySignal(s);
    } catch (err) {
      finish(err instanceof IdentityError ? err.message : "We couldn't join the call.");
    }
  }, [applySignal, finish, makePeer, patch]);

  const decline = useCallback(async () => {
    const call = stateRef.current.call;
    if (call) await talkApi.declineCall(call.id).catch(() => undefined);
    teardown();
    setState(IDLE);
  }, [teardown]);

  const hangup = useCallback(async () => {
    const { phase, call } = stateRef.current;
    if (call) {
      const act = phase === "outgoing" ? talkApi.cancelCall : talkApi.endCall;
      await act(call.id).catch(() => undefined);
    }
    finish("Call ended.");
  }, [finish]);
  hangupRef.current = hangup;

  const toggleMute = useCallback(() => {
    const next = !stateRef.current.muted;
    for (const t of local.current?.getAudioTracks() ?? []) t.enabled = !next;
    patch({ muted: next });
  }, [patch]);
  const dismiss = useCallback(() => setState(IDLE), []);

  useRealtimeEvents((e: ServerEvent) => {
    const s = stateRef.current;
    switch (e.type) {
      case "call.incoming":
        if (s.phase === "idle" || s.phase === "ended")
          setState({ ...IDLE, phase: "incoming", call: e.call });
        break;
      case "call.accepted":
        if (cur.current?.id === e.callId && cur.current.role === "caller") {
          patch({ phase: "connecting" });
          void (async () => {
            const conn = await makePeer();
            const offer = await conn.createOffer();
            await conn.setLocalDescription(offer);
            sendFrame({
              type: "call.signal",
              callId: e.callId,
              data: { kind: "offer", sdp: offer.sdp },
            });
            for (const q of queue.current.splice(0)) await applySignal(q);
          })().catch(() => finish("We couldn't set up the call."));
        }
        break;
      case "call.signal":
        if (s.call?.id === e.callId) void applySignal(e.data);
        break;
      case "call.peer":
        if (s.call?.id === e.callId && s.phase === "connected" && e.state === "reconnecting")
          patch({ message: `${s.call.person.displayName} is reconnecting…` });
        else if (s.call?.id === e.callId && e.state !== "reconnecting") patch({ message: null });
        break;
      case "call.ended":
        if (s.call?.id === e.callId)
          finish(endMessage(e.reason, s.call.direction, s.call.person.displayName));
        break;
    }
  });

  // After our own connection to VEYA came back mid-call: confirm the call is still live, nudge ICE.
  const prevStatus = useRef(rt.status);
  useEffect(() => {
    const was = prevStatus.current;
    prevStatus.current = rt.status;
    if (rt.status !== "open" || was === "open") return;
    const s = stateRef.current;
    void talkApi
      .activeCall()
      .then(({ call }) => {
        const cs = stateRef.current;
        if (
          !call &&
          cs.call &&
          ["outgoing", "incoming", "connecting", "connected", "reconnecting"].includes(cs.phase)
        )
          finish("The call ended while you were offline.");
        else if (
          call &&
          cs.phase === "idle" &&
          call.direction === "incoming" &&
          call.status === "ringing"
        )
          setState({ ...IDLE, phase: "incoming", call });
        else if (call && s.phase === "reconnecting") void restartIce();
      })
      .catch(() => undefined);
  }, [rt.status, finish, restartIce]);

  // Closing or reloading the tab ends the call right away instead of leaving the other person on a dead line.
  useEffect(() => {
    const onHide = () => {
      const { phase, call } = stateRef.current;
      if (!call || ["idle", "ended"].includes(phase)) return;
      const action = phase === "outgoing" ? "cancel" : phase === "incoming" ? "decline" : "end";
      void fetch(`${API_URL}/v1/calls/${call.id}/${action}`, {
        method: "POST",
        keepalive: true,
        credentials: "include",
      }).catch(() => undefined);
    };
    window.addEventListener("pagehide", onHide);
    return () => window.removeEventListener("pagehide", onHide);
  }, []);

  const api = useMemo(
    () => ({ state, start, answer, decline, hangup, toggleMute, dismiss }),
    [state, start, answer, decline, hangup, toggleMute, dismiss],
  );
  return <Ctx.Provider value={api}>{children}</Ctx.Provider>;
}

export function useCall(): CallApi {
  const v = useContext(Ctx);
  if (!v) throw new Error("useCall must be used inside CallProvider");
  return v;
}
