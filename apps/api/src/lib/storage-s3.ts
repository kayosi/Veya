import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { KEY_RE, type ObjectStorage } from "./storage";

const TYPES: Record<string, string> = { mp3: "audio/mpeg", mp4: "video/mp4", webp: "image/webp" };

export interface S3Options {
  bucket: string;
  region: string;
  /** Set for S3-compatible services (Cloudflare R2, MinIO, Backblaze B2, …). */
  endpoint?: string | undefined;
  forcePathStyle?: boolean | undefined;
  /** Optional key prefix inside the bucket, e.g. "prod/". */
  prefix?: string | undefined;
}

/**
 * S3-compatible object storage. Credentials come from the SDK's standard chain
 * (AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY, instance role, …), never from our own env schema.
 * The bucket must be PRIVATE: every read goes through the API, which checks access per request.
 */
export class S3Storage implements ObjectStorage {
  private readonly client: S3Client;
  constructor(private readonly o: S3Options) {
    this.client = new S3Client({
      region: o.region,
      ...(o.endpoint ? { endpoint: o.endpoint } : {}),
      forcePathStyle: o.forcePathStyle ?? false,
    });
  }
  private key(key: string): string {
    if (!KEY_RE.test(key)) throw new Error("invalid storage key");
    return `${this.o.prefix ?? ""}${key}`;
  }
  async put(key: string, data: Buffer): Promise<void> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.o.bucket,
        Key: this.key(key),
        Body: data,
        ContentType: TYPES[key.split(".").pop() ?? ""] ?? "application/octet-stream",
        CacheControl: "private, no-store",
      }),
    );
  }
  async get(key: string): Promise<Buffer | null> {
    try {
      const r = await this.client.send(
        new GetObjectCommand({ Bucket: this.o.bucket, Key: this.key(key) }),
      );
      return r.Body ? Buffer.from(await r.Body.transformToByteArray()) : null;
    } catch (err) {
      const e = err as { name?: string; $metadata?: { httpStatusCode?: number } };
      if (e.name === "NoSuchKey" || e.$metadata?.httpStatusCode === 404) return null;
      throw err;
    }
  }
  async delete(key: string): Promise<void> {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.o.bucket, Key: this.key(key) }));
  }
}
