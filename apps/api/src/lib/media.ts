import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { MAX_POST_IMAGE_BYTES, MAX_VOICE_INTRO_SECONDS } from "@veya/shared";
import sharp from "sharp";
import { AppError } from "./errors";

const run = promisify(execFile);

export const MAX_AVATAR_BYTES = 5 * 1024 * 1024;
export const MAX_AUDIO_BYTES = 4 * 1024 * 1024;
/** Public voice posts run up to 3 minutes, so the raw upload (e.g. a WAV) may be larger than a message. */
export const MAX_POST_AUDIO_BYTES = 16 * 1024 * 1024;

/**
 * Re-encodes any accepted photo to a 512×512 WebP. Re-encoding is the security control:
 * it drops EXIF/GPS metadata (which can reveal precise location) and any payload hidden in the
 * original file. SVG and animated formats are rejected by the format allow-list.
 */
export async function processAvatar(input: Buffer): Promise<Buffer> {
  if (input.length === 0 || input.length > MAX_AVATAR_BYTES) {
    throw new AppError("PAYLOAD_TOO_LARGE", "Choose a photo under 5 MB.");
  }
  try {
    const img = sharp(input, { limitInputPixels: 40_000_000, failOn: "error" });
    const meta = await img.metadata();
    if (!meta.format || !["jpeg", "png", "webp"].includes(meta.format)) {
      throw new AppError("VALIDATION_ERROR", "Use a JPEG, PNG or WebP photo.");
    }
    if ((meta.pages ?? 1) > 1)
      throw new AppError("VALIDATION_ERROR", "Animated images aren't supported.");
    return await img.rotate().resize(512, 512, { fit: "cover" }).webp({ quality: 82 }).toBuffer(); // no withMetadata(): EXIF is dropped
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError("VALIDATION_ERROR", "We couldn't read that image. Try another photo.");
  }
}

/** A photo attached to a text post: re-encoded to WebP, longest side 1280, EXIF/GPS dropped. */
export async function processPostImage(
  input: Buffer,
): Promise<{ data: Buffer; width: number; height: number }> {
  if (input.length === 0 || input.length > MAX_POST_IMAGE_BYTES)
    throw new AppError("PAYLOAD_TOO_LARGE", "Choose a photo under 8 MB.");
  try {
    const img = sharp(input, { limitInputPixels: 60_000_000, failOn: "error" });
    const meta = await img.metadata();
    if (!meta.format || !["jpeg", "png", "webp"].includes(meta.format))
      throw new AppError("VALIDATION_ERROR", "Use a JPEG, PNG or WebP photo.");
    if ((meta.pages ?? 1) > 1)
      throw new AppError("VALIDATION_ERROR", "Animated images aren't supported.");
    const { data, info } = await img
      .rotate()
      .resize(1280, 1280, { fit: "inside", withoutEnlargement: true })
      .webp({ quality: 80 })
      .toBuffer({ resolveWithObject: true });
    return { data, width: info.width, height: info.height };
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError("VALIDATION_ERROR", "We couldn't read that image. Try another photo.");
  }
}

/** Container sniffed from magic bytes (never from the file name or client MIME type). */
export function sniffAudioFormat(b: Buffer): "webm" | "ogg" | "mp4" | "mp3" | "wav" | null {
  if (b.length < 12) return null;
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return "webm";
  if (b.toString("latin1", 0, 4) === "OggS") return "ogg";
  if (b.toString("latin1", 4, 8) === "ftyp") return "mp4";
  if (b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WAVE") return "wav";
  if (b.toString("latin1", 0, 3) === "ID3" || (b[0] === 0xff && ((b[1] ?? 0) & 0xe0) === 0xe0))
    return "mp3";
  return null;
}

const FFMPEG_FORMAT: Record<string, string> = {
  webm: "matroska,webm",
  ogg: "ogg",
  mp4: "mov,mp4,m4a,3gp,3g2,mj2",
  mp3: "mp3",
  wav: "wav",
};

/**
 * Validates and normalises a voice introduction: decodes it with ffmpeg and re-encodes to a mono
 * 64 kbps MP3 that plays on every browser, with all metadata stripped. Garbage, video files and
 * over-long clips are rejected. The demuxer is forced from the sniffed type so ffmpeg never follows
 * playlists or other references inside an uploaded file.
 */
export async function processVoiceIntro(
  input: Buffer,
  maxSeconds: number = MAX_VOICE_INTRO_SECONDS,
  maxBytes: number = MAX_AUDIO_BYTES,
): Promise<{ data: Buffer; seconds: number }> {
  if (input.length === 0) throw new AppError("VALIDATION_ERROR", "That recording is empty.");
  if (input.length > maxBytes) {
    throw new AppError("PAYLOAD_TOO_LARGE", "That recording is too large.");
  }
  const fmt = sniffAudioFormat(input);
  if (!fmt) throw new AppError("VALIDATION_ERROR", "That doesn't look like an audio recording.");

  const dir = await mkdtemp(join(tmpdir(), "veya-vi-"));
  const inPath = join(dir, `in-${randomBytes(6).toString("hex")}`);
  const outPath = join(dir, "out.mp3");
  try {
    await writeFile(inPath, input, { mode: 0o600 });
    let probe: { format?: { duration?: string }; streams?: { codec_type?: string }[] };
    try {
      const { stdout } = await run(
        "ffprobe",
        [
          "-v",
          "error",
          "-f",
          FFMPEG_FORMAT[fmt] as string,
          "-show_entries",
          "format=duration:stream=codec_type",
          "-of",
          "json",
          inPath,
        ],
        { timeout: 10_000, maxBuffer: 1 << 20 },
      );
      probe = JSON.parse(stdout);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT")
        throw new AppError(
          "SERVICE_UNAVAILABLE",
          "Voice introductions aren't available right now.",
        );
      throw new AppError("VALIDATION_ERROR", "We couldn't read that recording.");
    }
    const kinds = (probe.streams ?? []).map((s) => s.codec_type);
    // Browser recordings (MediaRecorder WebM) carry no duration in their header: measure it after decoding.
    let duration = Number(probe.format?.duration);
    const known = Number.isFinite(duration);
    if (!kinds.includes("audio") || kinds.includes("video"))
      throw new AppError("VALIDATION_ERROR", "That file must contain audio only.");
    const checkLength = () => {
      if (!Number.isFinite(duration) || duration < 1)
        throw new AppError("VALIDATION_ERROR", "That recording is too short.");
      if (duration > maxSeconds + 1)
        throw new AppError("VALIDATION_ERROR", `Keep it under ${maxSeconds} seconds.`);
    };
    if (known) checkLength();
    try {
      await run(
        "ffmpeg",
        [
          "-v",
          "error",
          "-y",
          "-f",
          FFMPEG_FORMAT[fmt] as string,
          "-i",
          inPath,
          "-vn",
          "-map_metadata",
          "-1",
          "-t",
          String(known ? maxSeconds : maxSeconds + 2),
          "-ac",
          "1",
          "-ar",
          "24000",
          "-b:a",
          "64k",
          "-f",
          "mp3",
          outPath,
        ],
        { timeout: 30_000 },
      );
    } catch {
      throw new AppError("VALIDATION_ERROR", "We couldn't process that recording.");
    }
    if (!known) {
      try {
        const { stdout } = await run(
          "ffprobe",
          ["-v", "error", "-f", "mp3", "-show_entries", "format=duration", "-of", "json", outPath],
          { timeout: 10_000 },
        );
        duration = Number(JSON.parse(stdout).format?.duration);
      } catch {
        throw new AppError("VALIDATION_ERROR", "We couldn't read that recording.");
      }
      checkLength();
    }
    return {
      data: await readFile(outPath),
      seconds: Math.min(Math.round(duration), maxSeconds),
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Serves a whole in-memory file with optional single-range support (iOS Safari needs ranges for audio). */
export function parseRange(
  header: string | undefined,
  size: number,
): { start: number; end: number } | "invalid" | null {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (!m) return "invalid";
  let start: number;
  let end: number;
  if (m[1] === "") {
    const suffix = Number(m[2]);
    if (!suffix) return "invalid";
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  return start > end || start >= size ? "invalid" : { start, end };
}
