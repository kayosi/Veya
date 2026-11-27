import { beforeEach, describe, expect, it, vi } from "vitest";
import { computePeaks } from "./audio-peaks";
import { formatClock, relativePosition } from "./compare";
import { describeMicError, pickMimeType } from "./recorder";
import { audioUrl, resetEngineToken, VoiceError, voiceApi } from "./voice-client";

describe("recorder helpers", () => {
  it("prefers webm/opus, falls back to mp4 (Safari), else lets the browser choose", () => {
    expect(pickMimeType(() => true)).toBe("audio/webm;codecs=opus");
    expect(pickMimeType((t) => t === "audio/mp4")).toBe("audio/mp4");
    expect(pickMimeType(() => false)).toBeUndefined();
  });

  it("explains microphone failures in plain language", () => {
    expect(describeMicError(new DOMException("x", "NotAllowedError"))).toMatch(/blocked/i);
    expect(describeMicError(new DOMException("x", "NotFoundError"))).toMatch(/microphone/i);
    expect(describeMicError(new DOMException("x", "NotReadableError"))).toMatch(/another app/i);
    expect(describeMicError(new Error("weird"))).toMatch(/upload/i);
  });
});

describe("compare helpers", () => {
  it("keeps the relative position between versions of different length", () => {
    expect(relativePosition(5, 10)).toBe(0.5);
    expect(relativePosition(15, 10)).toBe(1);
    expect(relativePosition(-1, 10)).toBe(0);
    expect(relativePosition(3, 0)).toBe(0);
    expect(relativePosition(Number.NaN, 10)).toBe(0);
  });
  it("formats clocks", () => {
    expect(formatClock(65)).toBe("1:05");
    expect(formatClock(Number.NaN)).toBe("0:00");
  });
});

describe("computePeaks", () => {
  it("normalises to 0–1 with a visible floor", () => {
    const x = new Float32Array(1000);
    x[10] = 0.5;
    x[990] = -0.25;
    const p = computePeaks(x, 10);
    expect(p).toHaveLength(10);
    expect(Math.max(...p)).toBe(1);
    expect(Math.min(...p)).toBeGreaterThanOrEqual(0.08);
  });
  it("handles empty input", () => {
    expect(computePeaks(new Float32Array(0), 10)).toEqual([]);
  });
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** Answers the token request itself, and everything else with `reply`. */
const engineMock = (
  reply: (url: string, init?: RequestInit) => Response,
  token: string | null = null,
) =>
  vi.fn(async (url: string, init?: RequestInit) =>
    url.endsWith("/v1/voice-studio/token")
      ? json({ token, expiresAt: token ? new Date(Date.now() + 1_800_000).toISOString() : null })
      : reply(url, init),
  );

describe("voiceApi", () => {
  beforeEach(() => resetEngineToken());

  it("sends the person's token to the engine, and puts it on audio URLs", async () => {
    const f = engineMock(() => json({ items: [] }), "alice.123.abc");
    vi.stubGlobal("fetch", f);
    await voiceApi.listSaved();
    const call = f.mock.calls.find(([u]) => u.endsWith("/v1/saved"));
    expect(new Headers(call?.[1]?.headers).get("authorization")).toBe("Bearer alice.123.abc");
    expect(audioUrl("/v1/saved/x/audio.mp3")).toContain("?token=alice.123.abc");
    // One token request serves later calls.
    await voiceApi.listSaved();
    expect(f.mock.calls.filter(([u]) => u.endsWith("/voice-studio/token"))).toHaveLength(1);
  });

  it("sends nothing extra when the engine is in open development mode", async () => {
    const f = engineMock(() => json({ items: [] }), null);
    vi.stubGlobal("fetch", f);
    await voiceApi.listSaved();
    const call = f.mock.calls.find(([u]) => u.endsWith("/v1/saved"));
    expect(new Headers(call?.[1]?.headers).has("authorization")).toBe(false);
    expect(audioUrl("/v1/saved/x/audio.mp3")).not.toContain("token");
  });

  it("asks the person to sign in again when no token can be had", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json({ error: {} }, 401)));
    await expect(voiceApi.listSaved()).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
  });

  it("surfaces the engine's own error code and message", async () => {
    const body = {
      error: { code: "NO_SPEECH_DETECTED", message: "Try a quieter place.", requestId: "r" },
    };
    vi.stubGlobal(
      "fetch",
      engineMock(() => json(body, 422)),
    );
    const err = await voiceApi.upload(new Blob(["x"])).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(VoiceError);
    expect(err).toMatchObject({
      kind: "api",
      code: "NO_SPEECH_DETECTED",
      message: "Try a quieter place.",
    });
  });

  it("reports an unreachable engine as a network error", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
    await expect(voiceApi.modes()).rejects.toMatchObject({ kind: "network" });
  });

  it("rejects responses that do not match the contract", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json({ modes: [{ id: 1 }] })));
    await expect(voiceApi.modes()).rejects.toMatchObject({ kind: "invalid-response" });
  });

  it("handles non-JSON failures", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response("<html>502</html>", { status: 502 })),
    );
    await expect(voiceApi.modes()).rejects.toMatchObject({ kind: "invalid-response" });
  });
});
