import { TERMS_VERSION } from "@veya/shared";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import type { FastifyRequest } from "fastify";
import {
  authTokens,
  profiles,
  sessions,
  userCredentials,
  userPreferences,
  users,
} from "../../db/schema";
import { type AppContext, appUrl } from "../../lib/context";
import { dummyHash, hashPassword, newToken, sha256, verifyPassword } from "../../lib/crypto";
import { templates } from "../../lib/email";
import { AppError } from "../../lib/errors";
import { passwordProblem } from "./password-policy";
import { createSession, revokeAllSessions } from "./session";
import { assertNotLocked, clearFailures, recordFailure } from "./throttle";
import { isReservedUsername } from "./usernames";

const HOUR = 3_600_000;
const VERIFY_TTL = 24 * HOUR;
const RESET_TTL = HOUR;

type TokenKind = "email_verify" | "password_reset" | "email_change";

const isUniqueViolation = (err: unknown, constraint?: string): boolean => {
  const e = err as {
    code?: string;
    constraint?: string;
    cause?: { code?: string; constraint?: string };
  };
  const code = e.code ?? e.cause?.code;
  const name = e.constraint ?? e.cause?.constraint;
  return code === "23505" && (!constraint || name === constraint);
};

export function createAuthService(ctx: AppContext) {
  const { db, env, mailer } = ctx;
  const link = (path: string, token: string) =>
    `${appUrl(env)}${path}?token=${encodeURIComponent(token)}`;

  /** Delivery is fire-and-forget so response time never reveals whether an address exists. */
  const sendAsync = (to: string, body: { subject: string; text: string }) => {
    void mailer
      .send({ to, ...body })
      .catch((err: unknown) => ctx.log.error({ err: (err as Error).message }, "email send failed"));
  };

  async function issueToken(
    userId: string,
    kind: TokenKind,
    ttlMs: number,
    newEmail?: string,
  ): Promise<string> {
    // One live token per kind: a new request invalidates the previous one.
    await db
      .update(authTokens)
      .set({ usedAt: new Date() })
      .where(
        and(eq(authTokens.userId, userId), eq(authTokens.kind, kind), isNull(authTokens.usedAt)),
      );
    const token = newToken();
    await db.insert(authTokens).values({
      userId,
      kind,
      tokenHash: sha256(token),
      newEmail: newEmail ?? null,
      expiresAt: new Date(Date.now() + ttlMs),
    });
    return token;
  }

  /** Atomically consumes a valid token. Wrong, used and expired tokens are indistinguishable. */
  async function consumeToken(token: string, kind: TokenKind) {
    const [row] = await db
      .update(authTokens)
      .set({ usedAt: new Date() })
      .where(
        and(
          eq(authTokens.tokenHash, sha256(token)),
          eq(authTokens.kind, kind),
          isNull(authTokens.usedAt),
          gt(authTokens.expiresAt, new Date()),
        ),
      )
      .returning();
    if (!row)
      throw new AppError(
        "INVALID_TOKEN",
        "This link is invalid or has expired. Request a new one.",
      );
    return row;
  }

  async function register(input: {
    email: string;
    password: string;
    username: string;
    displayName: string;
  }): Promise<void> {
    const problem = passwordProblem(input.password, input);
    if (problem)
      throw new AppError("VALIDATION_ERROR", "The request is invalid.", [
        { path: "password", message: problem },
      ]);

    // Username availability is checked FIRST and independently of the email, so the response for a
    // taken username is identical whether or not the email already has an account.
    const unavailable = new AppError("CONFLICT", "That username isn't available.", [
      { path: "username", message: "That username isn't available." },
    ]);
    if (isReservedUsername(input.username)) throw unavailable;
    const [taken] = await db
      .select({ id: profiles.userId })
      .from(profiles)
      .where(sql`lower(${profiles.handle}) = ${input.username}`);
    if (taken) throw unavailable;

    // Hash always, even when the email exists, so timing does not reveal it.
    const passwordHash = await hashPassword(input.password);

    const [existing] = await db
      .select({ userId: userCredentials.userId })
      .from(userCredentials)
      .where(eq(userCredentials.email, input.email));
    if (existing) {
      sendAsync(
        input.email,
        templates.alreadyRegistered(`${appUrl(env)}/login`, `${appUrl(env)}/forgot-password`),
      );
      return;
    }

    let userId: string;
    try {
      userId = await db.transaction(async (tx) => {
        const [u] = await tx.insert(users).values({}).returning({ id: users.id });
        if (!u) throw new Error("user insert failed");
        const now = new Date();
        await tx.insert(userCredentials).values({
          userId: u.id,
          email: input.email,
          passwordHash,
          ageConfirmedAt: now,
          termsAcceptedAt: now,
          termsVersion: TERMS_VERSION,
        });
        await tx
          .insert(profiles)
          .values({ userId: u.id, handle: input.username, displayName: input.displayName });
        await tx.insert(userPreferences).values({ userId: u.id });
        return u.id;
      });
    } catch (err) {
      if (isUniqueViolation(err, "user_credentials_email_uidx")) return; // lost a race to the same email: stay silent
      if (isUniqueViolation(err)) throw unavailable;
      throw err;
    }
    const token = await issueToken(userId, "email_verify", VERIFY_TTL);
    sendAsync(input.email, templates.verify(link("/verify-email", token)));
  }

  async function verifyEmail(token: string): Promise<void> {
    const row = await consumeToken(token, "email_verify");
    await db
      .update(userCredentials)
      .set({ emailVerifiedAt: new Date() })
      .where(and(eq(userCredentials.userId, row.userId), isNull(userCredentials.emailVerifiedAt)));
  }

  async function resendVerification(email: string): Promise<void> {
    const [cred] = await db.select().from(userCredentials).where(eq(userCredentials.email, email));
    if (!cred || cred.emailVerifiedAt) return;
    // At most one new link per minute per account.
    const [recent] = await db
      .select({ id: authTokens.id })
      .from(authTokens)
      .where(
        and(
          eq(authTokens.userId, cred.userId),
          eq(authTokens.kind, "email_verify"),
          gt(authTokens.createdAt, new Date(Date.now() - 60_000)),
        ),
      );
    if (recent) return;
    const token = await issueToken(cred.userId, "email_verify", VERIFY_TTL);
    sendAsync(email, templates.verify(link("/verify-email", token)));
  }

  async function login(email: string, password: string, req: FastifyRequest) {
    const key = `login:${sha256(email)}`;
    await assertNotLocked(db, key);
    const [cred] = await db.select().from(userCredentials).where(eq(userCredentials.email, email));
    // Always verify against *something* so unknown emails cost the same as wrong passwords.
    const ok = await verifyPassword(cred?.passwordHash ?? (await dummyHash()), password);
    if (!cred || !ok) {
      await recordFailure(db, key);
      throw new AppError("INVALID_CREDENTIALS", "That email and password don't match.");
    }
    const [user0] = await db
      .select({ status: users.status, until: users.suspendedUntil })
      .from(users)
      .where(eq(users.id, cred.userId));
    let user = user0 ? { status: user0.status } : undefined;
    // A time-limited suspension that has run out ends here, even if the daily job has not run yet.
    if (user0?.status === "suspended" && user0.until && user0.until.getTime() <= Date.now()) {
      await db
        .update(users)
        .set({ status: "active", suspendedUntil: null })
        .where(and(eq(users.id, cred.userId), eq(users.status, "suspended")));
      user = { status: "active" };
    }
    if (user?.status === "suspended") {
      throw new AppError(
        "FORBIDDEN",
        "This account is suspended. You can ask for a review at /appeal.",
      );
    }
    if (!user || (user.status !== "active" && user.status !== "pending_deletion")) {
      throw new AppError(
        "FORBIDDEN",
        "This account isn't available. Contact support if you think this is a mistake.",
      );
    }
    await clearFailures(db, key);
    const session = await createSession(db, env, cred.userId, req);
    return { userId: cred.userId, ...session };
  }

  async function requestPasswordReset(email: string): Promise<void> {
    const [cred] = await db
      .select({ userId: userCredentials.userId })
      .from(userCredentials)
      .where(eq(userCredentials.email, email));
    if (!cred) return;
    // Cap abuse of the mailer: at most 3 reset emails per account per hour (silently).
    const [{ n } = { n: 0 }] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(authTokens)
      .where(
        and(
          eq(authTokens.userId, cred.userId),
          eq(authTokens.kind, "password_reset"),
          gt(authTokens.createdAt, new Date(Date.now() - HOUR)),
        ),
      );
    if (n >= 3) return;
    const token = await issueToken(cred.userId, "password_reset", RESET_TTL);
    sendAsync(email, templates.reset(link("/reset-password", token)));
  }

  async function resetPassword(token: string, password: string): Promise<void> {
    // Validate the token first without consuming it, so a weak password doesn't burn the link.
    const [row] = await db
      .select()
      .from(authTokens)
      .where(
        and(
          eq(authTokens.tokenHash, sha256(token)),
          eq(authTokens.kind, "password_reset"),
          isNull(authTokens.usedAt),
          gt(authTokens.expiresAt, new Date()),
        ),
      );
    if (!row)
      throw new AppError(
        "INVALID_TOKEN",
        "This link is invalid or has expired. Request a new one.",
      );
    const [cred] = await db
      .select()
      .from(userCredentials)
      .where(eq(userCredentials.userId, row.userId));
    const [profile] = await db
      .select({ handle: profiles.handle })
      .from(profiles)
      .where(eq(profiles.userId, row.userId));
    const problem = passwordProblem(password, { email: cred?.email, username: profile?.handle });
    if (problem)
      throw new AppError("VALIDATION_ERROR", "The request is invalid.", [
        { path: "password", message: problem },
      ]);

    const consumed = await consumeToken(token, "password_reset");
    const passwordHash = await hashPassword(password);
    await db
      .update(userCredentials)
      .set({
        passwordHash,
        passwordChangedAt: new Date(),
        // Clicking a link sent to the address proves control of it.
        emailVerifiedAt: cred?.emailVerifiedAt ?? new Date(),
      })
      .where(eq(userCredentials.userId, consumed.userId));
    await revokeAllSessions(db, consumed.userId);
    if (cred) {
      await clearFailures(db, `login:${sha256(cred.email)}`);
      sendAsync(cred.email, templates.passwordChanged());
    }
  }

  async function changePassword(
    userId: string,
    sessionId: string,
    current: string,
    next: string,
  ): Promise<void> {
    const key = `pw:${userId}`;
    await assertNotLocked(db, key);
    const [cred] = await db
      .select()
      .from(userCredentials)
      .where(eq(userCredentials.userId, userId));
    if (!cred || !(await verifyPassword(cred.passwordHash, current))) {
      await recordFailure(db, key);
      throw new AppError("INVALID_CREDENTIALS", "Your current password is incorrect.");
    }
    await clearFailures(db, key);
    const [profile] = await db
      .select({ handle: profiles.handle })
      .from(profiles)
      .where(eq(profiles.userId, userId));
    const problem = passwordProblem(next, { email: cred.email, username: profile?.handle });
    if (problem)
      throw new AppError("VALIDATION_ERROR", "The request is invalid.", [
        { path: "newPassword", message: problem },
      ]);
    await db
      .update(userCredentials)
      .set({ passwordHash: await hashPassword(next), passwordChangedAt: new Date() })
      .where(eq(userCredentials.userId, userId));
    await revokeAllSessions(db, userId, sessionId); // every other device is signed out
    sendAsync(cred.email, templates.passwordChanged());
  }

  /** Re-authentication for sensitive actions (change email, delete account). */
  async function confirmPassword(userId: string, password: string): Promise<{ email: string }> {
    const key = `pw:${userId}`;
    await assertNotLocked(db, key);
    const [cred] = await db
      .select()
      .from(userCredentials)
      .where(eq(userCredentials.userId, userId));
    if (!cred || !(await verifyPassword(cred.passwordHash, password))) {
      await recordFailure(db, key);
      throw new AppError("INVALID_CREDENTIALS", "Your password is incorrect.");
    }
    await clearFailures(db, key);
    return { email: cred.email };
  }

  async function requestEmailChange(
    userId: string,
    newEmail: string,
    password: string,
  ): Promise<void> {
    const { email: oldEmail } = await confirmPassword(userId, password);
    if (newEmail === oldEmail) return;
    const [taken] = await db
      .select({ id: userCredentials.userId })
      .from(userCredentials)
      .where(eq(userCredentials.email, newEmail));
    if (taken) {
      // Same response either way. The owner of that address is told, the requester learns nothing.
      sendAsync(
        newEmail,
        templates.alreadyRegistered(`${appUrl(env)}/login`, `${appUrl(env)}/forgot-password`),
      );
      return;
    }
    const token = await issueToken(userId, "email_change", VERIFY_TTL, newEmail);
    sendAsync(newEmail, templates.emailChange(link("/confirm-email", token)));
    sendAsync(oldEmail, templates.emailChangeNotice());
  }

  async function confirmEmailChange(token: string, sessionUserId: string): Promise<void> {
    const row = await consumeToken(token, "email_change");
    // The link only works for the signed-in owner: a leaked link alone cannot take over the login email.
    if (row.userId !== sessionUserId || !row.newEmail)
      throw new AppError(
        "INVALID_TOKEN",
        "This link is invalid or has expired. Request a new one.",
      );
    const [old] = await db
      .select({ email: userCredentials.email })
      .from(userCredentials)
      .where(eq(userCredentials.userId, row.userId));
    try {
      await db
        .update(userCredentials)
        .set({ email: row.newEmail, emailVerifiedAt: new Date() })
        .where(eq(userCredentials.userId, row.userId));
    } catch (err) {
      if (isUniqueViolation(err))
        throw new AppError(
          "INVALID_TOKEN",
          "This link is invalid or has expired. Request a new one.",
        );
      throw err;
    }
    if (old) sendAsync(old.email, templates.emailChanged());
  }

  async function listSessions(userId: string, currentId: string) {
    const rows = await db
      .select()
      .from(sessions)
      .where(
        and(
          eq(sessions.userId, userId),
          isNull(sessions.revokedAt),
          gt(sessions.expiresAt, new Date()),
        ),
      )
      .orderBy(sql`${sessions.lastSeenAt} desc`);
    return rows.map((s) => ({
      id: s.id,
      createdAt: s.createdAt.toISOString(),
      lastSeenAt: s.lastSeenAt.toISOString(),
      userAgent: s.userAgent,
      ipHint: s.ipHint,
      current: s.id === currentId,
    }));
  }

  async function requestDeletion(userId: string, password: string): Promise<void> {
    const { email } = await confirmPassword(userId, password);
    await db
      .update(users)
      .set({ status: "pending_deletion", deletionRequestedAt: new Date() })
      .where(and(eq(users.id, userId), eq(users.status, "active")));
    await revokeAllSessions(db, userId);
    sendAsync(email, templates.deletionScheduled(env.DELETION_GRACE_DAYS));
  }

  async function cancelDeletion(userId: string): Promise<void> {
    await db
      .update(users)
      .set({ status: "active", deletionRequestedAt: null })
      .where(and(eq(users.id, userId), eq(users.status, "pending_deletion")));
  }

  return {
    register,
    verifyEmail,
    resendVerification,
    login,
    requestPasswordReset,
    resetPassword,
    changePassword,
    requestEmailChange,
    confirmEmailChange,
    listSessions,
    requestDeletion,
    cancelDeletion,
    issueToken,
  };
}
export type AuthService = ReturnType<typeof createAuthService>;
