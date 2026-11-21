import { fireEvent, render, screen } from "@testing-library/react";
import type { CallDto, ConversationSummary, MessageDto } from "@veya/shared";
import { describe, expect, it, vi } from "vitest";
import { classifyQuality, endMessage } from "@/lib/call";
import { backoffMs, wsUrl } from "@/lib/realtime";
import { dayLabel, markDeleted, markReadUpTo, mergeMessages, shortWhen } from "@/lib/talk-utils";
import { formatDuration } from "./CallPanel";
import { callLine, lastLine } from "./TalkPage";

const person = { username: "ada", displayName: "Ada", avatarUrl: null };
const msg = (seq: number, o: Partial<MessageDto> = {}): MessageDto => ({
  id: `m${seq}`,
  seq,
  conversationId: "c",
  sender: person,
  mine: false,
  kind: "text",
  body: `b${seq}`,
  voice: null,
  createdAt: new Date(2026, 10, 20, 10, seq).toISOString(),
  deleted: null,
  read: null,
  clientId: null,
  ...o,
});

describe("call helpers", () => {
  it("classifies quality from measured values", () => {
    expect(classifyQuality({})).toBe("unknown");
    expect(classifyQuality({ rtt: 0.05, loss: 0, jitter: 0.005 })).toBe("good");
    expect(classifyQuality({ rtt: 0.25 })).toBe("fair");
    expect(classifyQuality({ loss: 0.05 })).toBe("fair");
    expect(classifyQuality({ rtt: 0.5 })).toBe("poor");
    expect(classifyQuality({ loss: 0.2 })).toBe("poor");
  });
  it("explains how a call ended in plain words, from the viewer's side", () => {
    expect(endMessage("missed", "outgoing", "Ada")).toBe("Ada didn't pick up.");
    expect(endMessage("missed", "incoming", "Ada")).toBe("Missed call.");
    expect(endMessage("cancelled", "incoming", "Ada")).toBe("Ada stopped calling.");
    expect(endMessage("busy", "outgoing", "Ada")).toMatch(/another call/);
    expect(endMessage("network", null, "Ada")).toMatch(/connection was lost/);
  });
  it("formats durations", () => {
    expect(formatDuration(5)).toBe("0:05");
    expect(formatDuration(125)).toBe("2:05");
  });
});

describe("realtime helpers", () => {
  it("derives the socket URL from the API URL", () => {
    expect(wsUrl("http://localhost:4000")).toBe("ws://localhost:4000/v1/realtime");
    expect(wsUrl("https://api.veya.app")).toBe("wss://api.veya.app/v1/realtime");
  });
  it("backs off exponentially with a cap and jitter", () => {
    expect(backoffMs(0, 0.5)).toBe(500);
    expect(backoffMs(3, 0.5)).toBe(4000);
    expect(backoffMs(20, 0.5)).toBe(15000);
    expect(backoffMs(2, 0)).toBeLessThan(backoffMs(2, 1));
  });
});

describe("message list helpers", () => {
  it("merges without duplicates, in order", () => {
    const out = mergeMessages([msg(2), msg(1)], [msg(3), msg(2, { body: "edited" })]);
    expect(out.map((m) => m.seq)).toEqual([1, 2, 3]);
    expect(out[1]?.body).toBe("edited");
  });
  it("turns a deleted message into a tombstone", () => {
    const [m] = markDeleted(
      [msg(1, { kind: "voice", voice: { url: "/x", seconds: 3, kind: "natural" } })],
      "m1",
      "admin",
    );
    expect(m).toMatchObject({ body: null, voice: null, deleted: { by: "admin" } });
  });
  it("marks only my earlier unread messages as read", () => {
    const out = markReadUpTo(
      [
        msg(1, { mine: true, read: false }),
        msg(5, { mine: true, read: false }),
        msg(2, { read: null }),
      ],
      3,
    );
    expect(out.map((m) => m.read)).toEqual([true, false, null]);
  });
  it("labels days and times", () => {
    const now = new Date(2026, 10, 20, 12);
    expect(dayLabel(new Date(2026, 10, 20, 9).toISOString(), now)).toBe("Today");
    expect(dayLabel(new Date(2026, 10, 19, 9).toISOString(), now)).toBe("Yesterday");
    expect(shortWhen(new Date(now.getTime() - 30_000).toISOString(), now)).toBe("now");
    expect(shortWhen(new Date(now.getTime() - 5 * 60_000).toISOString(), now)).toBe("5 min");
  });
});

describe("inbox text", () => {
  const base: ConversationSummary = {
    id: "c",
    kind: "direct",
    title: "Ada",
    person,
    memberCount: 2,
    lastMessage: null,
    lastActivityAt: new Date().toISOString(),
    unread: 0,
    muted: false,
    archived: false,
    established: false,
    invited: false,
  };
  it("describes the last message without leaking deleted content", () => {
    expect(lastLine(base)).toBe("Say hello");
    expect(
      lastLine({
        ...base,
        lastMessage: {
          kind: "voice",
          snippet: null,
          voiceKind: "musical",
          at: "",
          fromMe: true,
          deleted: false,
        },
      }),
    ).toBe("You: Musical message");
    expect(
      lastLine({
        ...base,
        lastMessage: {
          kind: "text",
          snippet: "secret",
          voiceKind: null,
          at: "",
          fromMe: false,
          deleted: true,
        },
      }),
    ).toBe("Message deleted");
    expect(lastLine({ ...base, kind: "group", invited: true })).toBe("Invitation to join");
  });
  it("describes calls from the viewer's side", () => {
    const c: CallDto = {
      id: "1",
      conversationId: "c",
      direction: "incoming",
      person,
      status: "ended",
      endReason: "missed",
      createdAt: "",
      answeredAt: null,
      endedAt: "",
      durationSeconds: null,
      missed: true,
    };
    expect(callLine(c)).toBe("Missed call");
    expect(
      callLine({
        ...c,
        missed: false,
        direction: "outgoing",
        endReason: "completed",
        durationSeconds: 65,
      }),
    ).toBe("Outgoing · 1:05");
    expect(callLine({ ...c, missed: false, endReason: "network", durationSeconds: 10 })).toBe(
      "Incoming · dropped after 0:10",
    );
  });
});

const callState = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
vi.mock("@/lib/call", async (orig) => ({
  ...(await orig<typeof import("@/lib/call")>()),
  useCall: () => ({
    state: callState.value,
    answer: vi.fn(),
    decline: vi.fn(),
    hangup: vi.fn(),
    toggleMute: vi.fn(),
    dismiss: vi.fn(),
    start: vi.fn(),
  }),
}));
vi.mock("@/lib/realtime", async (orig) => ({
  ...(await orig<typeof import("@/lib/realtime")>()),
  useRealtime: () => ({ status: "open", subscribe: () => () => undefined, send: () => true }),
}));

describe("CallPanel", async () => {
  const { CallPanel } = await import("./CallPanel");
  const base = {
    call: { person, direction: "incoming" },
    muted: false,
    quality: "good",
    seconds: 0,
    message: null,
    remoteStream: null,
  };
  it("renders nothing when there is no call", () => {
    callState.value = { ...base, phase: "idle" };
    const { container } = render(<CallPanel />);
    expect(container.textContent).toBe("");
  });
  it("offers answer and decline to an incoming call", () => {
    callState.value = { ...base, phase: "incoming" };
    render(<CallPanel />);
    expect(screen.getByTestId("call-status").textContent).toMatch(/calling you/);
    expect(screen.getByTestId("call-accept")).toBeTruthy();
    expect(screen.getByTestId("call-decline")).toBeTruthy();
    expect(screen.queryByTestId("call-mute")).toBeNull();
  });
  it("shows mute, quality, duration and end for a connected call, and reconnecting honestly", () => {
    callState.value = { ...base, phase: "connected", seconds: 75, muted: true, quality: "poor" };
    const { rerender } = render(<CallPanel />);
    expect(screen.getByTestId("call-status").textContent).toContain("1:15");
    expect(screen.getByTestId("call-mute").getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("call-quality").getAttribute("data-quality")).toBe("poor");
    callState.value = { ...base, phase: "reconnecting", message: "Reconnecting…" };
    rerender(<CallPanel />);
    expect(screen.getByTestId("call-status").textContent).toMatch(/Reconnecting/);
    expect(screen.getByTestId("call-hangup")).toBeTruthy();
  });
  it("tells the person what happened and lets them close it", () => {
    callState.value = { ...base, phase: "ended", message: "Microphone access is blocked." };
    render(<CallPanel />);
    expect(screen.getByTestId("call-status").textContent).toBe("Microphone access is blocked.");
    fireEvent.click(screen.getByTestId("call-dismiss"));
  });
});
