import type { Env } from "../config/env";
import { AppError } from "./errors";

/**
 * Fetches a result the person kept in the musical voice studio. The engine is the only source of
 * "musical" audio, so anything that comes from here may be labelled musical; uploads never can be.
 */
export async function fetchSavedMusicalAudio(env: Env, savedId: string): Promise<Buffer> {
  if (!env.VOICE_ENGINE_URL)
    throw new AppError("SERVICE_UNAVAILABLE", "The musical voice studio isn't connected.");
  try {
    const res = await fetch(new URL(`/v1/saved/${savedId}/audio.mp3`, env.VOICE_ENGINE_URL), {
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
