import { API_URL } from "./api-client";

/**
 * Usage events for ranking and author insights. Counters only, and only when allowed:
 *  - not signed in → nothing;
 *  - the browser says Global Privacy Control or Do-Not-Track → nothing is even sent;
 *  - the person's own "don't record what I view" preference is enforced by the server.
 * Each thing is reported at most once per page session, batched, never blocking the interface.
 */
export type TrackEvent =
  | { type: "impression" | "play" | "complete"; postId: string }
  | { type: "profile_visit"; username: string }
  | { type: "visit" };

export interface TrackerOptions {
  send: (events: TrackEvent[]) => Promise<void>;
  privacySignal?: () => boolean;
  flushMs?: number;
  maxBatch?: number;
}

export function browserPrivacySignal(): boolean {
  if (typeof navigator === "undefined") return true;
  const n = navigator as Navigator & { globalPrivacyControl?: boolean };
  return n.globalPrivacyControl === true || n.doNotTrack === "1";
}

export function createTracker(o: TrackerOptions) {
  const flushMs = o.flushMs ?? 5000;
  const maxBatch = o.maxBatch ?? 20;
  let enabled = false;
  let queue: TrackEvent[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;
  const seen = new Set<string>();

  const allowed = () => enabled && !(o.privacySignal ?? browserPrivacySignal)();

  async function flush() {
    if (timer) clearTimeout(timer);
    timer = null;
    if (queue.length === 0) return;
    const batch = queue.slice(0, 50);
    queue = queue.slice(50);
    try {
      await o.send(batch);
    } catch {
      /* analytics must never get in the way; the batch is dropped */
    }
    if (queue.length) timer = setTimeout(() => void flush(), flushMs);
  }

  function add(key: string, e: TrackEvent) {
    if (!allowed() || seen.has(key)) return;
    seen.add(key);
    queue.push(e);
    if (queue.length >= maxBatch) void flush();
    else if (!timer) timer = setTimeout(() => void flush(), flushMs);
  }

  return {
    /** Turn tracking on for a signed-in person, off on sign-out (and forget the session). */
    setEnabled(on: boolean) {
      enabled = on;
      if (!on) {
        queue = [];
        seen.clear();
        if (timer) clearTimeout(timer);
        timer = null;
      }
    },
    impression: (postId: string) => add(`i:${postId}`, { type: "impression", postId }),
    play: (postId: string) => add(`p:${postId}`, { type: "play", postId }),
    complete: (postId: string) => add(`c:${postId}`, { type: "complete", postId }),
    profileVisit: (username: string) => add(`v:${username}`, { type: "profile_visit", username }),
    visit: () => add("visit", { type: "visit" }),
    flush,
    get pending() {
      return queue.length;
    },
  };
}

export const tracker = createTracker({
  async send(events) {
    await fetch(`${API_URL}/v1/events`, {
      method: "POST",
      credentials: "include",
      keepalive: true,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ events }),
    });
  },
});

if (typeof document !== "undefined")
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") void tracker.flush();
  });
