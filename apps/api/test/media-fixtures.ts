import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import sharp from "sharp";

export const ffmpeg = (args: string[]): Buffer =>
  execFileSync("ffmpeg", ["-v", "error", "-y", ...args], { maxBuffer: 50 * 1024 * 1024 });

/** A sine tone as a WAV file of the given length. */
export const wav = (seconds: number): Buffer =>
  ffmpeg([
    "-f",
    "lavfi",
    "-i",
    `sine=frequency=330:duration=${seconds}`,
    "-ar",
    "16000",
    "-ac",
    "1",
    "-f",
    "wav",
    "pipe:1",
  ]);
export const ogg = (seconds: number): Buffer =>
  ffmpeg([
    "-f",
    "lavfi",
    "-i",
    `sine=frequency=330:duration=${seconds}`,
    "-c:a",
    "libvorbis",
    "-f",
    "ogg",
    "pipe:1",
  ]);
/** MP4 with a video track: must be rejected as a voice introduction. */
export const videoMp4 = (): Buffer => {
  const out = `/tmp/veya-fixture-${process.pid}-${Date.now()}.mp4`;
  execFileSync("ffmpeg", [
    "-v",
    "error",
    "-y",
    "-f",
    "lavfi",
    "-i",
    "color=c=red:s=64x64:d=2",
    "-f",
    "lavfi",
    "-i",
    "sine=d=2",
    "-c:v",
    "mpeg4",
    "-c:a",
    "aac",
    "-shortest",
    out,
  ]);
  return readFileSync(out);
};

/** A JPEG that carries EXIF metadata, including a GPS position, to prove it gets stripped. */
export async function jpegWithGps(): Promise<Buffer> {
  return sharp({ create: { width: 900, height: 600, channels: 3, background: "#7465F5" } })
    .withExif({
      IFD0: { Copyright: "secret-owner", Artist: "secret-artist" },
      IFD3: {
        GPSLatitudeRef: "S",
        GPSLatitude: "1/1 17/1 0/1",
        GPSLongitudeRef: "E",
        GPSLongitude: "36/1 49/1 0/1",
      },
    })
    .jpeg()
    .toBuffer();
}
export const png = () =>
  sharp({ create: { width: 64, height: 64, channels: 3, background: "#FF758F" } })
    .png()
    .toBuffer();
