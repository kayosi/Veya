import { createHash, randomBytes } from "node:crypto";
import { type Algorithm, hash, verify } from "@node-rs/argon2";

/** 256-bit random, URL-safe. Used for session cookies and email tokens. */
export const newToken = (): string => randomBytes(32).toString("base64url");

/** Tokens are stored hashed: a database leak must not yield usable sessions or links. */
export const sha256 = (value: string): string => createHash("sha256").update(value).digest("hex");

// Argon2id at the OWASP minimum profile (19 MiB, t=2, p=1). The parameters are stored inside each
// hash, so they can be raised later; verification keeps working for older hashes.
const ARGON2ID = 2 as Algorithm;
const OPTIONS = { algorithm: ARGON2ID, memoryCost: 19_456, timeCost: 2, parallelism: 1 };

/** NFKC so the same password typed on different devices/keyboards hashes identically. */
const prepare = (password: string): string => password.normalize("NFKC");

export const hashPassword = (password: string): Promise<string> => hash(prepare(password), OPTIONS);

export async function verifyPassword(storedHash: string, password: string): Promise<boolean> {
  try {
    return await verify(storedHash, prepare(password));
  } catch {
    return false;
  }
}

let dummy: Promise<string> | undefined;
/** A real hash of a random password: verifying against it costs the same as a real account. */
export const dummyHash = (): Promise<string> => {
  dummy ??= hashPassword(newToken());
  return dummy;
};
