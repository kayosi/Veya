import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";

/**
 * Object storage abstraction. The local-disk driver is for development and a single node.
 * Production should swap in an S3-compatible driver (docs/architecture.md); nothing else changes
 * because callers only deal in opaque keys that the API generates itself (never user input).
 */
export interface ObjectStorage {
  put(key: string, data: Buffer): Promise<void>;
  get(key: string): Promise<Buffer | null>;
  delete(key: string): Promise<void>;
}

export const KEY_RE =
  /^(avatars|voice-intros|messages|evidence|posts)\/[0-9a-f-]{36}\/[A-Za-z0-9_-]{16,64}\.(webp|mp3|mp4)$/;

export class LocalStorage implements ObjectStorage {
  private readonly root: string;
  constructor(dir: string) {
    this.root = resolve(dir);
  }
  private path(key: string): string {
    if (!KEY_RE.test(key)) throw new Error("invalid storage key");
    const p = resolve(this.root, key);
    if (!p.startsWith(this.root + sep)) throw new Error("invalid storage key");
    return p;
  }
  async put(key: string, data: Buffer): Promise<void> {
    const p = this.path(key);
    await mkdir(dirname(p), { recursive: true });
    await writeFile(p, data, { mode: 0o600 });
  }
  async get(key: string): Promise<Buffer | null> {
    try {
      return await readFile(this.path(key));
    } catch {
      return null;
    }
  }
  async delete(key: string): Promise<void> {
    await rm(this.path(key), { force: true });
  }
}

/** In-memory driver for tests. */
export class MemoryStorage implements ObjectStorage {
  readonly files = new Map<string, Buffer>();
  async put(key: string, data: Buffer) {
    if (!KEY_RE.test(key)) throw new Error("invalid storage key");
    this.files.set(key, data);
  }
  async get(key: string) {
    return this.files.get(key) ?? null;
  }
  async delete(key: string) {
    this.files.delete(key);
  }
}

/** Picks the driver from configuration. `local` is for development and a single node. */
export async function createStorage(env: {
  STORAGE_DRIVER: "local" | "s3";
  STORAGE_DIR: string;
  S3_BUCKET?: string | undefined;
  S3_REGION: string;
  S3_ENDPOINT?: string | undefined;
  S3_FORCE_PATH_STYLE: boolean;
  S3_PREFIX?: string | undefined;
}): Promise<ObjectStorage> {
  if (env.STORAGE_DRIVER === "local") return new LocalStorage(env.STORAGE_DIR);
  if (!env.S3_BUCKET) throw new Error("STORAGE_DRIVER=s3 needs S3_BUCKET.");
  const { S3Storage } = await import("./storage-s3");
  return new S3Storage({
    bucket: env.S3_BUCKET,
    region: env.S3_REGION,
    endpoint: env.S3_ENDPOINT,
    forcePathStyle: env.S3_FORCE_PATH_STYLE,
    prefix: env.S3_PREFIX,
  });
}
