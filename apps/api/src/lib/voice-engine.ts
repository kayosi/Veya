import { createHmac } from "node:crypto";
import { z } from "zod";
import type { Env } from "../config/env";
import { AppError } from "./errors";

/**
 * A short-lived token that tells the voice engine whose recordings a request may touch:
 * `<owner>.<expiry>.<hmac-sha256>`. Returns null when the engine runs in open development mode.
 */
export function engineToken(
  env: Env,
  userId: string,
  ttlSeconds = 1800,
  now = Date.now(),
): string | null {
  if (!env.VOICE_ENGINE_AUTH_SECRET) return null;
  const body = `${userId}.${Math.floor(now / 1000) + ttlSeconds}`;
  return `${body}.${createHmac("sha256", env.VOICE_ENGINE_AUTH_SECRET).update(body).digest("hex")}`;
}
const authHeaders = (env: Env, userId: string): Record<string, string> => {
  const t = engineToken(env, userId, 120);
  return t ? { authorization: `Bearer ${t}` } : {};
};

/**
 * Fetches a result the person kept in the musical voice studio. The engine is the only source of
 * "musical" audio, so anything that comes from here may be labelled musical; uploads never can be.
 */
export async function fetchSavedMusicalAudio(
  env: Env,
  userId: string,
  savedId: string,
): Promise<Buffer> {
  if (!env.VOICE_ENGINE_URL)
    throw new AppError("SERVICE_UNAVAILABLE", "The musical voice studio isn't connected.");
  try {
    // The engine only answers for recordings that belong to this person; anyone else's looks like "not found".
    const res = await fetch(new URL(`/v1/saved/${savedId}/audio.mp3`, env.VOICE_ENGINE_URL), {
      headers: authHeaders(env, userId),
      signal: AbortSignal.timeout(10_000),
    });
    if (res.status === 404)
      throw new AppError("NOT_FOUND", "We couldn't find that saved recording.");
    if (!res.ok)
      throw new AppError(
        "SERVICE_UNAVAILABLE",
        "The musical voice studio isn't available right now.",
      );
    return Buffer.from(await res.arrayBuffer());
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError(
      "SERVICE_UNAVAILABLE",
      "The musical voice studio isn't available right now.",
    );
  }
}

const styleSchema = z.object({
  mode: z.string().min(1).max(32),
  params: z
    .record(z.string().max(40), z.union([z.number(), z.string().max(40), z.boolean()]))
    .refine((p) => Object.keys(p).length <= 20),
});

/**
 * The musical settings (mode and parameters) of a kept result. These are not personal data: no audio and
 * no transcript. They let another person open the studio with the same style.
 */
export async function fetchSavedStyle(
  env: Env,
  userId: string,
  savedId: string,
): Promise<z.infer<typeof styleSchema>> {
  if (!env.VOICE_ENGINE_URL)
    throw new AppError("SERVICE_UNAVAILABLE", "The musical voice studio isn't connected.");
  try {
    const res = await fetch(new URL("/v1/saved", env.VOICE_ENGINE_URL), {
      headers: authHeaders(env, userId),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error("engine");
    const body = (await res.json()) as {
      items?: { id?: string; mode?: unknown; params?: unknown }[];
    };
    const item = body.items?.find((i) => i.id === savedId);
    if (!item) throw new AppError("NOT_FOUND", "We couldn't find that saved recording.");
    const parsed = styleSchema.safeParse({ mode: item.mode, params: item.params ?? {} });
    if (!parsed.success) throw new AppError("SERVICE_UNAVAILABLE", "That style can't be shared.");
    return parsed.data;
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError(
      "SERVICE_UNAVAILABLE",
      "The musical voice studio isn't available right now.",
    );
  }
}
