import type { MessageDto } from "@veya/shared";

/** A message the person sent that the server hasn't confirmed yet (or that failed). */
export interface PendingMessage {
  clientId: string;
  kind: "text" | "voice";
  body?: string;
  blob?: Blob;
  savedId?: string;
  status: "sending" | "failed";
  error?: string;
  createdAt: string;
}

/** Merge server messages into a list: dedupe by id, keep ascending seq. */
export function mergeMessages(list: MessageDto[], incoming: MessageDto[]): MessageDto[] {
  const byId = new Map(list.map((m) => [m.id, m]));
  for (const m of incoming) byId.set(m.id, m);
  return [...byId.values()].sort((a, b) => a.seq - b.seq);
}

export function markDeleted(list: MessageDto[], id: string, by: "sender" | "admin"): MessageDto[] {
  return list.map((m) => (m.id === id ? { ...m, body: null, voice: null, deleted: { by } } : m));
}

/** Read ticks: everything of mine up to `upToSeq` is now read. */
export function markReadUpTo(list: MessageDto[], upToSeq: number): MessageDto[] {
  return list.map((m) =>
    m.mine && m.read === false && m.seq <= upToSeq ? { ...m, read: true } : m,
  );
}

export const dayKey = (iso: string): string => new Date(iso).toDateString();

export function dayLabel(iso: string, now = new Date()): string {
  const d = new Date(iso);
  const diff = Math.round(
    (new Date(now.toDateString()).getTime() - new Date(d.toDateString()).getTime()) / 86_400_000,
  );
  if (diff === 0) return "Today";
  if (diff === 1) return "Yesterday";
  return d.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" });
}

export const timeLabel = (iso: string): string =>
  new Date(iso).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });

/** Relative time for the inbox: "now", "5 min", time today, otherwise date. */
export function shortWhen(iso: string, now = new Date()): string {
  const d = new Date(iso);
  const mins = Math.floor((now.getTime() - d.getTime()) / 60_000);
  if (mins < 1) return "now";
  if (mins < 60) return `${mins} min`;
  if (d.toDateString() === now.toDateString()) return timeLabel(iso);
  return d.toLocaleDateString(undefined, { day: "numeric", month: "short" });
}
