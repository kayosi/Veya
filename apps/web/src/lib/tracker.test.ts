import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTracker, type TrackEvent } from "./tracker";

function make(signal = false, extra: { maxBatch?: number; fail?: boolean } = {}) {
  const sent: TrackEvent[][] = [];
  const t = createTracker({
    send: async (e) => {
      if (extra.fail) throw new Error("offline");
      sent.push(e);
    },
    privacySignal: () => signal,
    flushMs: 1000,
    maxBatch: extra.maxBatch,
  });
  return { t, sent };
}

describe("tracker", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("records nothing until enabled (signed out)", async () => {
    const { t, sent } = make();
    t.impression("a");
    await t.flush();
    expect(t.pending).toBe(0);
    expect(sent).toEqual([]);
  });

  it("dedupes per session and batches on a timer", async () => {
    const { t, sent } = make();
    t.setEnabled(true);
    t.impression("a");
    t.impression("a");
    t.play("a");
    t.profileVisit("ada");
    expect(t.pending).toBe(3);
    await vi.advanceTimersByTimeAsync(1000);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.map((e) => e.type)).toEqual(["impression", "play", "profile_visit"]);
  });

  it("flushes when the batch is full", async () => {
    const { t, sent } = make(false, { maxBatch: 2 });
    t.setEnabled(true);
    t.impression("a");
    t.impression("b");
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toHaveLength(1);
  });

  it("sends nothing under Global Privacy Control / Do-Not-Track", async () => {
    const { t, sent } = make(true);
    t.setEnabled(true);
    t.impression("a");
    t.visit();
    await t.flush();
    expect(sent).toEqual([]);
    expect(t.pending).toBe(0);
  });

  it("forgets the queue on sign-out", () => {
    const { t } = make();
    t.setEnabled(true);
    t.impression("a");
    t.setEnabled(false);
    expect(t.pending).toBe(0);
  });

  it("swallows send failures", async () => {
    const { t } = make(false, { fail: true });
    t.setEnabled(true);
    t.impression("a");
    await expect(t.flush()).resolves.toBeUndefined();
  });
});
