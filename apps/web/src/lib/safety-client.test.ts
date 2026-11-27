import { afterEach, describe, expect, it, vi } from "vitest";
import { safetyApi, staffApi } from "./safety-client";

const ok = (body: unknown, status = 200) =>
  new Response(status === 204 ? null : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

describe("safety client", () => {
  afterEach(() => vi.restoreAllMocks());

  it("mutes and unmutes with the right verbs and credentials", async () => {
    const f = vi.spyOn(globalThis, "fetch").mockResolvedValue(ok(null, 204));
    await safetyApi.mute("ana");
    await safetyApi.unmute("ana");
    expect(f.mock.calls.map((c) => (c[1] as RequestInit).method)).toEqual(["PUT", "DELETE"]);
    expect(String(f.mock.calls[0]?.[0])).toContain("/v1/users/ana/mute");
    expect((f.mock.calls[0]?.[1] as RequestInit | undefined)?.credentials).toBe("include");
  });

  it("sends an appeal body", async () => {
    const f = vi.spyOn(globalThis, "fetch").mockResolvedValue(ok({ appeal: { id: "1" } }));
    await safetyApi.appeal("abc", "please look again");
    expect(JSON.parse(String((f.mock.calls[0]?.[1] as RequestInit | undefined)?.body))).toEqual({
      actionId: "abc",
      message: "please look again",
    });
  });

  it("builds an encoded staff audio url", () => {
    expect(staffApi.audioUrl("a b")).toContain("/v1/staff/reports/a%20b/audio");
  });
});
