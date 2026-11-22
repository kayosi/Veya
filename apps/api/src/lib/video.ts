import { execFile } from "node:child_process";
import { mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { MAX_VIDEO_SECONDS } from "@veya/shared";
import sharp from "sharp";
import { AppError } from "./errors";

const run = promisify(execFile);

export type VideoContainer = "mp4" | "webm";
const DEMUXER: Record<VideoContainer, string> = {
  mp4: "mov,mp4,m4a,3gp,3g2,mj2",
  webm: "matroska,webm",
};

/** Container sniffed from the first bytes (never from the file name or the client's MIME type). */
export function sniffVideoContainer(head: Buffer): VideoContainer | null {
  if (head.length < 12) return null;
  if (head.toString("latin1", 4, 8) === "ftyp") return "mp4"; // mp4, mov, m4v
  if (head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) return "webm";
  return null;
}

export interface VideoProbe {
  seconds: number;
  width: number;
  height: number;
  hasAudio: boolean;
}

/**
 * Checks an uploaded file is a real video we are willing to process. The demuxer is forced from the
 * sniffed container so ffmpeg never follows playlists/URLs embedded in the file.
 */
export async function probeVideo(path: string, container: VideoContainer): Promise<VideoProbe> {
  let out: {
    format?: { duration?: string };
    streams?: { codec_type?: string; width?: number; height?: number }[];
  };
  try {
    const { stdout } = await run(
      "ffprobe",
      [
        "-v",
        "error",
        "-f",
        DEMUXER[container],
        "-show_entries",
        "format=duration:stream=codec_type,width,height",
        "-of",
        "json",
        path,
      ],
      { timeout: 15_000, maxBuffer: 1 << 20 },
    );
    out = JSON.parse(stdout);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT")
      throw new AppError("SERVICE_UNAVAILABLE", "Video uploads aren't available right now.");
    throw new AppError("VALIDATION_ERROR", "We couldn't read that video.");
  }
  const v = (out.streams ?? []).find((s) => s.codec_type === "video");
  const hasAudio = (out.streams ?? []).some((s) => s.codec_type === "audio");
  const seconds = Number(out.format?.duration);
  if (!v?.width || !v.height)
    throw new AppError("VALIDATION_ERROR", "That file doesn't contain a video.");
  if (v.width > 4096 || v.height > 4096)
    throw new AppError("VALIDATION_ERROR", "That video's resolution is too large (max 4096 px).");
  if (!Number.isFinite(seconds) || seconds < 1)
    throw new AppError("VALIDATION_ERROR", "That video is too short.");
  if (seconds > MAX_VIDEO_SECONDS + 1)
    throw new AppError("VALIDATION_ERROR", `Keep videos under ${MAX_VIDEO_SECONDS} seconds.`);
  return { seconds, width: v.width, height: v.height, hasAudio };
}

export interface TranscodedVideo {
  video: Buffer;
  thumb: Buffer;
  seconds: number;
  width: number;
  height: number;
}

/**
 * Normalises any accepted upload to H.264 (main) + AAC in MP4 with the index up front (plays on every
 * browser and starts before it has fully downloaded), longest side ≤ 1280, all metadata (including GPS)
 * dropped, and makes a WebP poster frame. `dir` is a scratch directory owned by the caller.
 */
export async function transcodeVideo(
  inPath: string,
  container: VideoContainer,
  dir: string,
  timeoutMs = 180_000,
): Promise<TranscodedVideo> {
  const outPath = join(dir, "out.mp4");
  const framePath = join(dir, "frame.png");
  await mkdir(dir, { recursive: true });
  try {
    await run(
      "ffmpeg",
      [
        "-v",
        "error",
        "-y",
        "-f",
        DEMUXER[container],
        "-i",
        inPath,
        "-map",
        "0:v:0",
        "-map",
        "0:a:0?",
        "-sn",
        "-dn",
        "-t",
        String(MAX_VIDEO_SECONDS),
        "-vf",
        "scale=w=1280:h=1280:force_original_aspect_ratio=decrease:force_divisible_by=2,format=yuv420p",
        "-r",
        "30",
        "-c:v",
        "libx264",
        "-profile:v",
        "main",
        "-preset",
        "veryfast",
        "-crf",
        "26",
        "-c:a",
        "aac",
        "-b:a",
        "96k",
        "-ac",
        "2",
        "-map_metadata",
        "-1",
        "-movflags",
        "+faststart",
        outPath,
      ],
      { timeout: timeoutMs, maxBuffer: 1 << 20 },
    );
  } catch {
    throw new AppError("VALIDATION_ERROR", "We couldn't process that video.");
  }
  const probe = await probeVideo(outPath, "mp4").catch(() => {
    throw new AppError("VALIDATION_ERROR", "We couldn't process that video.");
  });
  try {
    await run(
      "ffmpeg",
      [
        "-v",
        "error",
        "-y",
        "-ss",
        String(Math.min(1, probe.seconds / 2)),
        "-i",
        outPath,
        "-frames:v",
        "1",
        framePath,
      ],
      { timeout: 30_000 },
    );
    const thumb = await sharp(await readFile(framePath))
      .resize(640, 640, { fit: "inside", withoutEnlargement: true })
      .webp({ quality: 75 })
      .toBuffer();
    return {
      video: await readFile(outPath),
      thumb,
      seconds: Math.min(Math.round(probe.seconds), MAX_VIDEO_SECONDS),
      width: probe.width,
      height: probe.height,
    };
  } catch {
    throw new AppError("VALIDATION_ERROR", "We couldn't process that video.");
  } finally {
    await rm(framePath, { force: true });
  }
}

/** A small bounded FIFO of background jobs. Work is lost on restart (the caller recovers on boot). */
export class JobQueue {
  private running = 0;
  private waiting: (() => Promise<void>)[] = [];
  constructor(
    private readonly concurrency: number,
    private readonly maxWaiting: number,
  ) {}
  /** false when the queue is full: the caller should refuse the upload instead of accepting unbounded work. */
  tryEnqueue(job: () => Promise<void>): boolean {
    if (this.waiting.length >= this.maxWaiting && this.running >= this.concurrency) return false;
    this.waiting.push(job);
    this.pump();
    return true;
  }
  get size(): number {
    return this.running + this.waiting.length;
  }
  /** Resolves when everything accepted so far has finished (tests, graceful shutdown). */
  async idle(): Promise<void> {
    while (this.size > 0) await new Promise((r) => setTimeout(r, 25));
  }
  private pump(): void {
    while (this.running < this.concurrency && this.waiting.length > 0) {
      const job = this.waiting.shift() as () => Promise<void>;
      this.running++;
      job()
        .catch(() => undefined)
        .finally(() => {
          this.running--;
          this.pump();
        });
    }
  }
}
