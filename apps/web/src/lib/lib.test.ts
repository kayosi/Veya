import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { ApiClientError, apiGet } from "./api-client";
import { applyTheme, isThemePreference, readStoredTheme, storeTheme } from "./theme";

const schema = z.object({ ok: z.literal(true) });
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("apiGet", () => {
  it("returns validated data", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(json({ ok: true }));
    await expect(apiGet("/x", schema, { fetchImpl })).resolves.toEqual({ ok: true });
  });

  it("turns the documented error body into ApiClientError('api')", async () => {
    const body = { error: { code: "NOT_FOUND", message: "Nope", requestId: "r-1" } };
    const fetchImpl = vi.fn().mockResolvedValue(json(body, 404));
    const err = await apiGet("/x", schema, { fetchImpl }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiClientError);
    expect(err).toMatchObject({ kind: "api", code: "NOT_FOUND", status: 404, requestId: "r-1" });
  });

  it("reports network failures", async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"));
    await expect(apiGet("/x", schema, { fetchImpl })).rejects.toMatchObject({ kind: "network" });
  });

  it("rejects bodies that do not match the schema", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(json({ ok: false }));
    await expect(apiGet("/x", schema, { fetchImpl })).rejects.toMatchObject({
      kind: "invalid-response",
    });
  });

  it("handles non-JSON error responses", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(new Response("<html>bad gateway</html>", { status: 502 }));
    await expect(apiGet("/x", schema, { fetchImpl })).rejects.toMatchObject({
      kind: "invalid-response",
      status: 502,
    });
  });

  it("accepts a valid body on an allowed non-2xx status", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(json({ ok: true }, 503));
    await expect(apiGet("/x", schema, { fetchImpl, acceptStatuses: [503] })).resolves.toEqual({
      ok: true,
    });
  });

  it("times out instead of hanging", async () => {
    const fetchImpl = vi.fn(
      (_url: unknown, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(new DOMException("aborted", "AbortError")),
          );
        }),
    );
    await expect(
      apiGet("/x", schema, { fetchImpl: fetchImpl as unknown as typeof fetch, timeoutMs: 20 }),
    ).rejects.toMatchObject({
      kind: "timeout",
    });
  });
});

describe("theme", () => {
  it("validates preferences", () => {
    expect(isThemePreference("dark")).toBe(true);
    expect(isThemePreference("purple")).toBe(false);
  });
  it("persists, applies and clears the preference", () => {
    storeTheme("dark");
    expect(readStoredTheme()).toBe("dark");
    applyTheme("dark");
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    storeTheme("system");
    applyTheme("system");
    expect(readStoredTheme()).toBe("system");
    expect(document.documentElement.hasAttribute("data-theme")).toBe(false);
  });
  it("survives storage that throws", () => {
    const spy = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(readStoredTheme()).toBe("system");
    spy.mockRestore();
  });
});
