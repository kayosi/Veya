import { afterEach, describe, expect, it, vi } from "vitest";
import { IdentityError, idApi, mediaSrc } from "./identity-client";

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

afterEach(() => vi.unstubAllGlobals());

describe("identity client", () => {
  it("sends the session cookie and JSON, never a token in script-visible storage", async () => {
    const f = vi.fn().mockResolvedValue(json(200, { user: { id: "1" } }));
    vi.stubGlobal("fetch", f);
    await idApi.me();
    const init = f.mock.calls[0]?.[1] as RequestInit;
    expect(init.credentials).toBe("include");
    expect(JSON.stringify(init.headers)).not.toMatch(/authorization/i);
  });

  it("maps API validation issues to form fields", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        json(400, {
          error: {
            code: "VALIDATION_FAILED",
            message: "Bad",
            issues: [{ path: "username", message: "Taken" }],
          },
        }),
      ),
    );
    const e = await idApi.login("a@b.co", "x").catch((x) => x);
    expect(e).toBeInstanceOf(IdentityError);
    expect(e.status).toBe(400);
    expect(e.fields.username).toBe("Taken");
  });

  it("reports a network failure as a friendly error, not a crash", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("offline")));
    const e = await idApi.me().catch((x) => x);
    expect(e).toBeInstanceOf(IdentityError);
    expect(e.kind).toBe("network");
  });

  it("passes the saved id to the voice-intro import", async () => {
    const f = vi.fn().mockResolvedValue(json(200, { user: {} }));
    vi.stubGlobal("fetch", f);
    await idApi.importVoiceIntro("abc");
    const [url, init] = f.mock.calls[0] as [string, RequestInit];
    expect(url).toContain("/v1/me/voice-intro/import");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ savedId: "abc" });
  });

  it("mediaSrc leaves absent media absent", () => {
    expect(mediaSrc(null)).toBeUndefined();
  });
});
