import { z } from "zod";
import { API_URL } from "./api-client";

export const VOICE_URL = (
  process.env.NEXT_PUBLIC_VOICE_ENGINE_URL ?? "http://localhost:4100"
).replace(/\/$/, "");

/** Everything that can go wrong talking to the voice engine, in one shape the UI can switch on. */
export class VoiceError extends Error {
  readonly kind: "network" | "timeout" | "api" | "invalid-response";
  readonly code: string | undefined;
  constructor(kind: VoiceError["kind"], message: string, code?: string) {
    super(message);
    this.name = "VoiceError";
    this.kind = kind;
    this.code = code;
  }
}

const sources = z.object({ mp3: z.string(), m4a: z.string() });
const paramSpec = z.object({
  name: z.string(),
  label: z.string(),
  kind: z.enum(["slider", "choice", "toggle"]),
  default: z.union([z.number(), z.string(), z.boolean()]),
  min: z.number().optional(),
  max: z.number().optional(),
  choices: z.array(z.object({ value: z.string(), label: z.string() })).optional(),
});
export type ParamSpec = z.infer<typeof paramSpec>;

const mode = z.object({
  id: z.string(),
  label: z.string(),
  description: z.string(),
  params: z.array(paramSpec),
  processed: z.boolean(),
});
export type ModeInfo = z.infer<typeof mode>;

const recording = z.object({
  id: z.string(),
  seconds: z.number(),
  audio: sources,
  analysis: z.object({
    medianPitchHz: z.number(),
    voicedSeconds: z.number(),
    syllables: z.number(),
  }),
});
export type Recording = z.infer<typeof recording>;

const result = z.object({
  resultId: z.string(),
  mode: z.string(),
  params: z.record(z.string(), z.union([z.number(), z.string(), z.boolean()])),
  seconds: z.number(),
  audio: sources,
  metrics: z
    .object({
      processing_ms: z.number().optional(),
      guard: z.object({ softened: z.boolean(), applied_intensity: z.number() }).optional(),
    })
    .loose(),
});
export type ProcessResult = z.infer<typeof result>;

const savedItem = z.object({
  id: z.string(),
  mode: z.string(),
  seconds: z.number().nullable().optional(),
  savedAt: z.number().nullable().optional(),
  audio: sources,
});
export type SavedItem = z.infer<typeof savedItem>;

const errorBody = z.object({ error: z.object({ code: z.string(), message: z.string() }) });

/**
 * The engine has no accounts: the VEYA API hands a signed-in person a short-lived token that names them, and
 * the engine keeps their recordings apart from everyone else's. `null` = the engine is in open development mode.
 */
let cached: { token: string | null; until: number } | null = null;
async function engineToken(fetchImpl: typeof fetch = fetch): Promise<string | null> {
  if (cached && cached.until - Date.now() > 120_000) return cached.token;
  try {
    const res = await fetchImpl(`${API_URL}/v1/voice-studio/token`, {
      method: "POST",
      credentials: "include",
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) throw new Error("token");
    const body = (await res.json()) as { token: string | null; expiresAt: string | null };
    cached = {
      token: body.token,
      until: body.expiresAt ? Date.parse(body.expiresAt) : Date.now() + 600_000,
    };
    return cached.token;
  } catch {
    cached = null;
    throw new VoiceError("api", "Please sign in again to use the studio.", "UNAUTHENTICATED");
  }
}
export const resetEngineToken = () => {
  cached = null;
};

async function call<S extends z.ZodType>(
  path: string,
  schema: S | null,
  init: RequestInit = {},
  timeoutMs = 60_000,
  fetchImpl: typeof fetch = fetch,
): Promise<z.output<S> | undefined> {
  const timeout = AbortSignal.timeout(timeoutMs);
  let res: Response;
  const token = path === "/health" || path === "/v1/modes" ? null : await engineToken(fetchImpl);
  const headers = new Headers(init.headers);
  if (token) headers.set("authorization", `Bearer ${token}`);
  try {
    res = await fetchImpl(`${VOICE_URL}${path}`, { ...init, headers, signal: timeout });
  } catch {
    if (timeout.aborted) throw new VoiceError("timeout", "That took too long. Please try again.");
    throw new VoiceError("network", "We can't reach the voice engine right now.");
  }
  if (!res.ok) {
    let json: unknown;
    try {
      json = await res.json();
    } catch {
      json = undefined;
    }
    const parsed = errorBody.safeParse(json);
    if (parsed.success)
      throw new VoiceError("api", parsed.data.error.message, parsed.data.error.code);
    throw new VoiceError("invalid-response", `Unexpected response (${res.status}).`);
  }
  if (!schema) return undefined;
  const parsed = schema.safeParse(await res.json().catch(() => undefined));
  if (!parsed.success)
    throw new VoiceError("invalid-response", "The voice engine sent an unexpected response.");
  return parsed.data;
}

export const voiceApi = {
  health: () => call("/health", z.object({ status: z.literal("ok") }), {}, 5000),
  modes: async () =>
    (await call("/v1/modes", z.object({ modes: z.array(mode) }), {}, 10_000))?.modes ?? [],
  upload: async (blob: Blob, filename = "recording") => {
    const form = new FormData();
    form.append("file", blob, filename);
    return call(
      "/v1/recordings",
      recording,
      { method: "POST", body: form },
      60_000,
    ) as Promise<Recording>;
  },
  process: (recId: string, modeId: string, params: Record<string, unknown>) =>
    call(
      `/v1/recordings/${recId}/process`,
      result,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ mode: modeId, params }),
      },
      90_000,
    ) as Promise<ProcessResult>,
  reject: (recId: string, resId: string) =>
    call(`/v1/recordings/${recId}/results/${resId}/reject`, null, { method: "POST" }),
  save: (recId: string, resId: string) =>
    call(`/v1/recordings/${recId}/results/${resId}/save`, z.object({ savedId: z.string() }), {
      method: "POST",
    }),
  deleteRecording: (recId: string) => call(`/v1/recordings/${recId}`, null, { method: "DELETE" }),
  listSaved: async () =>
    (await call("/v1/saved", z.object({ items: z.array(savedItem) }), {}, 10_000))?.items ?? [],
  deleteSaved: (id: string) => call(`/v1/saved/${id}`, null, { method: "DELETE" }),
};

/** Absolute URL for an audio path returned by the engine. */
export const audioUrl = (path: string) =>
  // <audio> can't send headers, so media URLs carry the same short-lived token in the query.
  `${VOICE_URL}${path}${cached?.token ? `?token=${encodeURIComponent(cached.token)}` : ""}`;
