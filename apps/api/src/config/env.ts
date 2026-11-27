import { z } from "zod";

/** Treat "true"/"1" as true; everything else (including unset) as false. */
const boolish = z
  .enum(["true", "false", "1", "0"])
  .default("false")
  .transform((v) => v === "true" || v === "1");

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  LOG_LEVEL: z.enum(["trace", "debug", "info", "warn", "error", "fatal", "silent"]).default("info"),
  API_HOST: z.string().min(1).default("0.0.0.0"),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  DATABASE_URL: z
    .string()
    .regex(/^postgres(ql)?:\/\//, "DATABASE_URL must be a postgres:// connection string"),
  WEB_ORIGIN: z
    .string()
    .default("http://localhost:3000")
    .transform((v) =>
      v
        .split(",")
        .map((o) => o.trim())
        .filter(Boolean),
    )
    .refine((list) => list.length > 0 && list.every((o) => URL.canParse(o)), {
      message: "WEB_ORIGIN must be one or more comma-separated absolute URLs",
    }),
  TRUST_PROXY: boolish,
  RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).default(300),

  // ── Authentication ────────────────────────────────────────────────────
  /** Absolute session lifetime. */
  SESSION_MAX_AGE_DAYS: z.coerce.number().int().min(1).max(365).default(30),
  /** A session unused for this long is dead, even before its absolute lifetime. */
  SESSION_IDLE_DAYS: z.coerce.number().int().min(1).max(365).default(14),
  /** Multiplies the per-route auth rate limits. 1 in production; tests raise it. */
  AUTH_RATE_LIMIT_SCALE: z.coerce.number().int().min(1).default(1),
  DELETION_GRACE_DAYS: z.coerce.number().int().min(0).max(365).default(30),

  // ── Email ─────────────────────────────────────────────────────────────
  /** log = prints messages (and their secret links) to the server log: DEVELOPMENT ONLY. */
  EMAIL_TRANSPORT: z.enum(["log", "smtp", "memory"]).optional(),
  /** e.g. smtps://user:pass@smtp.example.com:465 */
  SMTP_URL: z.string().optional(),
  EMAIL_FROM: z.string().default("VEYA <no-reply@localhost>"),

  // ── Media storage ─────────────────────────────────────────────────────
  /** Local disk storage for avatars and voice introductions (development / single node). */
  STORAGE_DIR: z.string().default(".data/uploads"),
  /** `local` (disk, dev / single node) or `s3` (any S3-compatible service; credentials via the AWS SDK chain). */
  STORAGE_DRIVER: z.enum(["local", "s3"]).default("local"),
  S3_BUCKET: z.string().optional(),
  S3_REGION: z.string().default("auto"),
  /** Only for S3-compatible services such as Cloudflare R2 or MinIO. */
  S3_ENDPOINT: z.url().optional(),
  S3_FORCE_PATH_STYLE: z.stringbool().default(false),
  S3_PREFIX: z.string().max(64).optional(),
  /** Base URL of the musical voice engine, used only to import a kept result as a voice introduction. */
  VOICE_ENGINE_URL: z.string().optional(),
  /** Shared with the voice engine (VOICE_ENGINE_AUTH_SECRET). Signs the per-person tokens that scope recordings to their owner. */
  VOICE_ENGINE_AUTH_SECRET: z.string().min(32).optional(),
  /** Videos transcoded at once. ffmpeg is CPU-heavy: keep this at or below the cores you can spare. */
  VIDEO_CONCURRENCY: z.coerce.number().int().min(1).max(16).default(1),
  /** Videos allowed to wait for a free worker before new uploads are refused with 503. */
  VIDEO_QUEUE_MAX: z.coerce.number().int().min(0).max(100).default(8),
  /** Live calls. Comma-separated stun:/turn: URLs. Without any, calls only work on the same network. */
  STUN_URLS: z.string().optional(),
  TURN_URLS: z.string().optional(),
  /** Shared secret with coturn (`static-auth-secret`). Credentials handed to clients are short-lived HMACs of it. */
  TURN_SECRET: z.string().min(16).optional(),
  TURN_TTL_SECONDS: z.coerce.number().int().min(60).max(86_400).default(3600),
  /** Seconds a call survives its peer's signaling connection being gone before it is ended as "network". */
  CALL_PEER_GRACE_SECONDS: z.coerce.number().int().min(1).max(300).default(30),
  /** Web Push (VAPID). Without both keys push is OFF and the API says so. Generate with `pnpm push:keys`. */
  VAPID_PUBLIC_KEY: z.string().min(80).max(100).optional(),
  VAPID_PRIVATE_KEY: z.string().min(40).max(60).optional(),
  VAPID_SUBJECT: z.string().max(200).default("mailto:admin@localhost"),
});

export type Env = Omit<z.infer<typeof envSchema>, "EMAIL_TRANSPORT"> & {
  EMAIL_TRANSPORT: "log" | "smtp" | "memory";
};

export class EnvError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EnvError";
  }
}

/**
 * Parses and validates configuration once, at startup. Fails fast with a readable
 * list of every problem (never prints values, which may be secrets).
 */
export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const result = envSchema.safeParse(source);
  const problems: string[] = result.success
    ? []
    : result.error.issues.map((i) => `  - ${i.path.join(".") || "(root)"}: ${i.message}`);
  if (result.success) {
    const e = result.data;
    const transport = e.EMAIL_TRANSPORT ?? (e.NODE_ENV === "test" ? "memory" : "log");
    if (e.NODE_ENV === "production" && transport !== "smtp") {
      problems.push(
        "  - EMAIL_TRANSPORT: production requires smtp (log would write secret links to logs)",
      );
    }
    if (transport === "smtp" && !e.SMTP_URL)
      problems.push("  - SMTP_URL: required when EMAIL_TRANSPORT=smtp");
    if (e.SMTP_URL && !URL.canParse(e.SMTP_URL))
      problems.push("  - SMTP_URL: must be a URL such as smtps://user:pass@host:465");
    if (e.VOICE_ENGINE_URL && !URL.canParse(e.VOICE_ENGINE_URL))
      problems.push("  - VOICE_ENGINE_URL: must be an absolute URL");
    if (e.NODE_ENV === "production" && e.VOICE_ENGINE_URL && !e.VOICE_ENGINE_AUTH_SECRET)
      problems.push(
        "  - VOICE_ENGINE_AUTH_SECRET: production requires it when VOICE_ENGINE_URL is set (otherwise anyone can read every person's kept recordings)",
      );
    if (e.TURN_URLS && !e.TURN_SECRET)
      problems.push("  - TURN_SECRET: required when TURN_URLS is set");
    if (problems.length === 0) return { ...e, EMAIL_TRANSPORT: transport };
  }
  throw new EnvError(`Invalid environment configuration:\n${problems.join("\n")}`);
}
