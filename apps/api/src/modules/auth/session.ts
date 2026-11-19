import { and, eq, gt, isNull, lt, ne, sql } from "drizzle-orm";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { Env } from "../../config/env";
import type { Database } from "../../db/client";
import { sessions, userCredentials, users } from "../../db/schema";
import { newToken, sha256 } from "../../lib/crypto";
import { AppError } from "../../lib/errors";

const DAY_MS = 86_400_000;
const TOUCH_INTERVAL_MS = 5 * 60_000; // refresh last_seen at most every 5 minutes
const MAX_SESSIONS_PER_USER = 20;

export interface AuthContext {
  userId: string;
  sessionId: string;
  emailVerified: boolean;
  status: "active" | "pending_deletion";
}

declare module "fastify" {
  interface FastifyRequest {
    auth: AuthContext | null;
  }
}

export const cookieName = (env: Pick<Env, "NODE_ENV">): string =>
  // __Host- pins the cookie to this exact host over HTTPS with no Domain attribute.
  env.NODE_ENV === "production" ? "__Host-veya_session" : "veya_session";

/** Coarse network hint for the "your devices" list: IPv4 /24 or IPv6 /48. Never the full address. */
export function ipHint(ip: string | undefined): string | null {
  if (!ip) return null;
  if (ip.includes(":")) return `${ip.split(":").slice(0, 3).join(":")}::/48`;
  const p = ip.split(".");
  return p.length === 4 ? `${p[0]}.${p[1]}.${p[2]}.0/24` : null;
}

export function setSessionCookie(
  reply: FastifyReply,
  env: Env,
  token: string,
  expires: Date,
): void {
  reply.setCookie(cookieName(env), token, {
    httpOnly: true,
    sameSite: "lax",
    secure: env.NODE_ENV === "production",
    path: "/",
    expires,
  });
}

export function clearSessionCookie(reply: FastifyReply, env: Env): void {
  reply.clearCookie(cookieName(env), {
    httpOnly: true,
    sameSite: "lax",
    secure: env.NODE_ENV === "production",
    path: "/",
  });
}

export async function createSession(
  db: Database,
  env: Env,
  userId: string,
  req: FastifyRequest,
): Promise<{ token: string; expiresAt: Date }> {
  const token = newToken();
  const expiresAt = new Date(Date.now() + env.SESSION_MAX_AGE_DAYS * DAY_MS);
  await db.insert(sessions).values({
    userId,
    tokenHash: sha256(token),
    expiresAt,
    userAgent: (req.headers["user-agent"] ?? "").toString().slice(0, 200) || null,
    ipHint: ipHint(req.ip),
  });
  // Cap concurrent sessions: drop the least recently used beyond the limit.
  await db.execute(sql`
    update sessions set revoked_at = now()
    where user_id = ${userId} and revoked_at is null and id in (
      select id from sessions where user_id = ${userId} and revoked_at is null
      order by last_seen_at desc offset ${MAX_SESSIONS_PER_USER})`);
  return { token, expiresAt };
}

/** Resolves a raw cookie token to an AuthContext, or null when it is unknown, revoked or expired. */
export async function resolveSession(
  db: Database,
  env: Env,
  token: string,
): Promise<AuthContext | null> {
  if (token.length < 20 || token.length > 100) return null;
  const idleCutoff = new Date(Date.now() - env.SESSION_IDLE_DAYS * DAY_MS);
  const [row] = await db
    .select({
      sessionId: sessions.id,
      userId: sessions.userId,
      lastSeenAt: sessions.lastSeenAt,
      status: users.status,
      verifiedAt: userCredentials.emailVerifiedAt,
    })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .innerJoin(userCredentials, eq(userCredentials.userId, sessions.userId))
    .where(
      and(
        eq(sessions.tokenHash, sha256(token)),
        isNull(sessions.revokedAt),
        gt(sessions.expiresAt, new Date()),
        gt(sessions.lastSeenAt, idleCutoff),
      ),
    );
  if (!row || (row.status !== "active" && row.status !== "pending_deletion")) return null;
  if (Date.now() - row.lastSeenAt.getTime() > TOUCH_INTERVAL_MS) {
    await db.update(sessions).set({ lastSeenAt: new Date() }).where(eq(sessions.id, row.sessionId));
  }
  return {
    userId: row.userId,
    sessionId: row.sessionId,
    emailVerified: row.verifiedAt !== null,
    status: row.status,
  };
}

export const revokeSession = (db: Database, sessionId: string, userId: string) =>
  db
    .update(sessions)
    .set({ revokedAt: new Date() })
    .where(and(eq(sessions.id, sessionId), eq(sessions.userId, userId), isNull(sessions.revokedAt)))
    .returning({ id: sessions.id });

/** Revokes every session of a user, optionally keeping one (the current device). */
export const revokeAllSessions = (db: Database, userId: string, exceptSessionId?: string) =>
  db
    .update(sessions)
    .set({ revokedAt: new Date() })
    .where(
      and(
        eq(sessions.userId, userId),
        isNull(sessions.revokedAt),
        exceptSessionId ? ne(sessions.id, exceptSessionId) : undefined,
      ),
    );

export const purgeDeadSessions = (db: Database, olderThanDays = 7) =>
  db.delete(sessions).where(lt(sessions.expiresAt, new Date(Date.now() - olderThanDays * DAY_MS)));

// ── Route guards ─────────────────────────────────────────────────────────
export interface GuardOptions {
  /** Pending-deletion accounts may only view themselves, cancel deletion and sign out. */
  allowPendingDeletion?: boolean;
  requireVerifiedEmail?: boolean;
}

export function authGuard(options: GuardOptions = {}) {
  return async (req: FastifyRequest): Promise<void> => {
    if (!req.auth) throw new AppError("UNAUTHENTICATED", "Please sign in to continue.");
    if (req.auth.status === "pending_deletion" && !options.allowPendingDeletion) {
      throw new AppError(
        "FORBIDDEN",
        "This account is scheduled for deletion. Sign in and choose “Keep my account” to restore it.",
      );
    }
    if (options.requireVerifiedEmail && !req.auth.emailVerified) {
      throw new AppError("EMAIL_NOT_VERIFIED", "Confirm your email address first.");
    }
  };
}
