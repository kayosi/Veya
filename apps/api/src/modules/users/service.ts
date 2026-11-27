import {
  type InterestDto,
  type MeDto,
  type Page,
  type PersonCard,
  type ProfileDto,
  type Relationship,
  type SessionDto,
  USERNAME_CHANGE_COOLDOWN_DAYS,
} from "@veya/shared";
import { and, eq, inArray, sql } from "drizzle-orm";
import {
  blocks,
  follows,
  interests,
  profiles,
  userCredentials,
  userInterests,
  userLanguages,
  userPreferences,
  users,
} from "../../db/schema";
import { type AppContext, appUrl } from "../../lib/context";
import { newToken } from "../../lib/crypto";
import { AppError } from "../../lib/errors";
import { processAvatar, processVoiceIntro } from "../../lib/media";
import { fetchSavedMusicalAudio } from "../../lib/voice-engine";
import { isReservedUsername } from "../auth/usernames";
import { publicAvailability } from "../meet/availability";
import { cancelPendingInvitations } from "../meet/pair";
import { notifierFor } from "../notifications/notifier";
import {
  type Access,
  contactAllowed,
  NO_RELATION,
  type Relation,
  resolveAccess,
} from "./visibility";

export interface Viewer {
  userId: string;
}
const DAY = 86_400_000;

type UpdatePatch = {
  displayName?: string;
  bio?: string | null;
  primaryLanguage?: string;
  languages?: string[];
  interests?: string[];
  openTo?: string[];
  countryCode?: string | null;
  timeZone?: string | null;
};

export function createUserService(ctx: AppContext) {
  const { db, env, storage } = ctx;
  const shareUrl = (username: string) => `${appUrl(env)}/u/${username}`;
  const avatarUrl = (username: string, key: string | null) =>
    key ? `/v1/users/${username}/avatar?v=${key.split("/").pop()?.slice(0, 8)}` : null;
  const voiceUrl = (username: string, key: string | null) =>
    key ? `/v1/users/${username}/voice-intro?v=${key.split("/").pop()?.slice(0, 8)}` : null;

  /** Profile + preferences + status for a username (case-insensitive). */
  async function findByUsername(username: string) {
    const [row] = await db
      .select({ p: profiles, prefs: userPreferences, status: users.status })
      .from(profiles)
      .innerJoin(users, eq(users.id, profiles.userId))
      .innerJoin(userPreferences, eq(userPreferences.userId, profiles.userId))
      .where(sql`lower(${profiles.handle}) = ${username.toLowerCase()}`);
    return row ?? null;
  }

  async function relation(viewerId: string | null, targetId: string): Promise<Relation> {
    if (!viewerId || viewerId === targetId) return NO_RELATION;
    const res = await db.execute<{
      bv: boolean;
      bt: boolean;
      vf: string | null;
      tf: string | null;
    }>(sql`
      select
        exists(select 1 from blocks where blocker_id = ${viewerId} and blocked_id = ${targetId}) as bv,
        exists(select 1 from blocks where blocker_id = ${targetId} and blocked_id = ${viewerId}) as bt,
        (select status from follows where follower_id = ${viewerId} and followee_id = ${targetId}) as vf,
        (select status from follows where follower_id = ${targetId} and followee_id = ${viewerId}) as tf`);
    const r = res.rows[0];
    return {
      blockedByViewer: Boolean(r?.bv),
      blockedByTarget: Boolean(r?.bt),
      viewerFollows: (r?.vf as Relation["viewerFollows"]) ?? null,
      targetFollows: (r?.tf as Relation["targetFollows"]) ?? null,
    };
  }

  async function counts(userId: string) {
    const res = await db.execute<{ followers: number; following: number; pending: number }>(sql`
      select
        (select count(*)::int from follows where followee_id = ${userId} and status = 'active') as followers,
        (select count(*)::int from follows where follower_id = ${userId} and status = 'active') as following,
        (select count(*)::int from follows where followee_id = ${userId} and status = 'pending') as pending`);
    return {
      followers: res.rows[0]?.followers ?? 0,
      following: res.rows[0]?.following ?? 0,
      pending: res.rows[0]?.pending ?? 0,
    };
  }

  const languagesOf = async (userId: string) =>
    (
      await db
        .select({ c: userLanguages.languageCode })
        .from(userLanguages)
        .where(eq(userLanguages.userId, userId))
        .orderBy(userLanguages.languageCode)
    ).map((r) => r.c);
  const interestsOf = async (userId: string) =>
    (
      await db
        .select({ s: interests.slug })
        .from(userInterests)
        .innerJoin(interests, eq(interests.id, userInterests.interestId))
        .where(eq(userInterests.userId, userId))
        .orderBy(interests.slug)
    ).map((r) => r.s);

  async function getMe(userId: string): Promise<MeDto> {
    const [row] = await db
      .select({
        p: profiles,
        prefs: userPreferences,
        status: users.status,
        deletionAt: users.deletionRequestedAt,
        email: userCredentials.email,
        verified: userCredentials.emailVerifiedAt,
      })
      .from(profiles)
      .innerJoin(users, eq(users.id, profiles.userId))
      .innerJoin(userPreferences, eq(userPreferences.userId, profiles.userId))
      .innerJoin(userCredentials, eq(userCredentials.userId, profiles.userId))
      .where(eq(profiles.userId, userId));
    if (!row) throw new AppError("NOT_FOUND", "That account no longer exists.");
    const [langs, ints, c] = await Promise.all([
      languagesOf(userId),
      interestsOf(userId),
      counts(userId),
    ]);
    const { p, prefs } = row;
    return {
      id: userId,
      email: row.email,
      emailVerified: row.verified !== null,
      status: row.status === "pending_deletion" ? "pending_deletion" : "active",
      deletionScheduledFor: row.deletionAt
        ? new Date(row.deletionAt.getTime() + env.DELETION_GRACE_DAYS * DAY).toISOString()
        : null,
      onboardingCompleted: p.onboardingCompletedAt !== null,
      profile: {
        username: p.handle,
        displayName: p.displayName,
        bio: p.bio,
        primaryLanguage: p.primaryLanguage,
        languages: langs,
        interests: ints,
        openTo: p.openTo,
        countryCode: p.countryCode,
        timeZone: p.timeZone,
        avatarUrl: avatarUrl(p.handle, p.avatarKey),
        voiceIntro:
          p.voiceIntroKey && p.voiceIntroKind && p.voiceIntroSeconds !== null
            ? {
                url: voiceUrl(p.handle, p.voiceIntroKey) as string,
                seconds: p.voiceIntroSeconds,
                kind: p.voiceIntroKind as "natural" | "musical",
              }
            : null,
        shareUrl: shareUrl(p.handle),
      },
      counts: { followers: c.followers, following: c.following, pendingRequests: c.pending },
      preferences: {
        whoCanMessage: prefs.whoCanMessage as never,
        whoCanInvite: prefs.whoCanInvite as never,
        discoveryVisibility: prefs.discoveryVisibility as never,
        profileVisibility: prefs.profileVisibility as never,
        locationSharing: prefs.locationSharing as never,
        notifyNewFollower: prefs.notifyNewFollower,
        notifyFollowRequest: prefs.notifyFollowRequest,
        notifyMessages: prefs.notifyMessages,
        notifyInvites: prefs.notifyInvites,
        notifyProductEmail: prefs.notifyProductEmail,
        notifyReactions: prefs.notifyReactions,
        notifyReplies: prefs.notifyReplies,
        notifyMentions: prefs.notifyMentions,
        notifyCommunity: prefs.notifyCommunity,
        notifyReminders: prefs.notifyReminders,
        analyticsOptOut: prefs.analyticsOptOut,
        sendReadReceipts: prefs.sendReadReceipts,
      },
    };
  }

  async function updateProfile(userId: string, patch: UpdatePatch): Promise<void> {
    let interestIds: string[] | undefined;
    if (patch.interests) {
      const slugs = [...new Set(patch.interests)];
      const found = slugs.length
        ? await db
            .select({ id: interests.id })
            .from(interests)
            .where(inArray(interests.slug, slugs))
        : [];
      if (found.length !== slugs.length)
        throw new AppError("VALIDATION_ERROR", "The request is invalid.", [
          { path: "interests", message: "Unknown interest." },
        ]);
      interestIds = found.map((f) => f.id);
    }
    await db.transaction(async (tx) => {
      const set: Record<string, unknown> = {};
      if (patch.displayName !== undefined) set.displayName = patch.displayName;
      if (patch.bio !== undefined) set.bio = patch.bio === "" ? null : patch.bio;
      if (patch.primaryLanguage !== undefined) set.primaryLanguage = patch.primaryLanguage;
      if (patch.openTo !== undefined) set.openTo = [...new Set(patch.openTo)];
      if (patch.countryCode !== undefined) set.countryCode = patch.countryCode;
      if (patch.timeZone !== undefined) set.timeZone = patch.timeZone;
      if (Object.keys(set).length)
        await tx.update(profiles).set(set).where(eq(profiles.userId, userId));
      if (patch.languages) {
        await tx.delete(userLanguages).where(eq(userLanguages.userId, userId));
        const codes = [...new Set(patch.languages)];
        if (codes.length)
          await tx
            .insert(userLanguages)
            .values(codes.map((languageCode) => ({ userId, languageCode })));
      }
      if (interestIds) {
        await tx.delete(userInterests).where(eq(userInterests.userId, userId));
        if (interestIds.length)
          await tx
            .insert(userInterests)
            .values(interestIds.map((interestId) => ({ userId, interestId })));
      }
    });
  }

  async function changeUsername(userId: string, username: string): Promise<void> {
    const [me] = await db
      .select({ handle: profiles.handle, changedAt: profiles.usernameChangedAt })
      .from(profiles)
      .where(eq(profiles.userId, userId));
    if (!me) throw new AppError("NOT_FOUND", "That account no longer exists.");
    if (me.handle === username) return;
    if (me.changedAt && Date.now() - me.changedAt.getTime() < USERNAME_CHANGE_COOLDOWN_DAYS * DAY) {
      throw new AppError(
        "CONFLICT",
        `You can change your username once every ${USERNAME_CHANGE_COOLDOWN_DAYS} days.`,
      );
    }
    const unavailable = new AppError("CONFLICT", "That username isn't available.", [
      { path: "username", message: "That username isn't available." },
    ]);
    if (isReservedUsername(username)) throw unavailable;
    try {
      await db
        .update(profiles)
        .set({ handle: username, usernameChangedAt: new Date() })
        .where(eq(profiles.userId, userId));
    } catch (err) {
      if (
        (err as { code?: string; cause?: { code?: string } }).code === "23505" ||
        (err as { cause?: { code?: string } }).cause?.code === "23505"
      )
        throw unavailable;
      throw err;
    }
  }

  async function usernameAvailable(username: string): Promise<boolean> {
    if (isReservedUsername(username)) return false;
    return !(await findByUsername(username));
  }

  async function completeOnboarding(userId: string, emailVerified: boolean): Promise<void> {
    if (!emailVerified)
      throw new AppError("EMAIL_NOT_VERIFIED", "Confirm your email address first.");
    const [p] = await db
      .select({ lang: profiles.primaryLanguage })
      .from(profiles)
      .where(eq(profiles.userId, userId));
    if (!p?.lang)
      throw new AppError("VALIDATION_ERROR", "The request is invalid.", [
        { path: "primaryLanguage", message: "Choose your preferred language." },
      ]);
    await db
      .update(profiles)
      .set({ onboardingCompletedAt: new Date() })
      .where(and(eq(profiles.userId, userId), sql`${profiles.onboardingCompletedAt} is null`));
  }

  // ── Media ──────────────────────────────────────────────────────────────
  const newKey = (prefix: "avatars" | "voice-intros", userId: string, ext: "webp" | "mp3") =>
    `${prefix}/${userId}/${newToken().slice(0, 22)}.${ext}`;

  async function setAvatar(userId: string, raw: Buffer): Promise<void> {
    const data = await processAvatar(raw);
    const key = newKey("avatars", userId, "webp");
    await storage.put(key, data);
    const [old] = await db
      .select({ k: profiles.avatarKey })
      .from(profiles)
      .where(eq(profiles.userId, userId));
    await db.update(profiles).set({ avatarKey: key }).where(eq(profiles.userId, userId));
    if (old?.k) await storage.delete(old.k);
  }
  async function removeAvatar(userId: string): Promise<void> {
    const [old] = await db
      .select({ k: profiles.avatarKey })
      .from(profiles)
      .where(eq(profiles.userId, userId));
    await db.update(profiles).set({ avatarKey: null }).where(eq(profiles.userId, userId));
    if (old?.k) await storage.delete(old.k);
  }
  async function setVoiceIntro(
    userId: string,
    raw: Buffer,
    kind: "natural" | "musical",
  ): Promise<void> {
    const { data, seconds } = await processVoiceIntro(raw);
    const key = newKey("voice-intros", userId, "mp3");
    await storage.put(key, data);
    const [old] = await db
      .select({ k: profiles.voiceIntroKey })
      .from(profiles)
      .where(eq(profiles.userId, userId));
    await db
      .update(profiles)
      .set({ voiceIntroKey: key, voiceIntroKind: kind, voiceIntroSeconds: seconds })
      .where(eq(profiles.userId, userId));
    if (old?.k) await storage.delete(old.k);
  }
  async function removeVoiceIntro(userId: string): Promise<void> {
    const [old] = await db
      .select({ k: profiles.voiceIntroKey })
      .from(profiles)
      .where(eq(profiles.userId, userId));
    await db
      .update(profiles)
      .set({ voiceIntroKey: null, voiceIntroKind: null, voiceIntroSeconds: null })
      .where(eq(profiles.userId, userId));
    if (old?.k) await storage.delete(old.k);
  }
  /** Imports a result the person kept in the musical voice studio. Marked "musical" so listeners know. */
  async function importVoiceIntro(userId: string, savedId: string): Promise<void> {
    await setVoiceIntro(userId, await fetchSavedMusicalAudio(env, userId, savedId), "musical");
  }

  // ── Public views ───────────────────────────────────────────────────────
  const card = (p: {
    handle: string;
    displayName: string;
    avatarKey: string | null;
  }): PersonCard => ({
    username: p.handle,
    displayName: p.displayName,
    avatarUrl: avatarUrl(p.handle, p.avatarKey),
  });

  /** Everything a viewer may know about a profile, or null when it must look nonexistent. */
  async function viewProfile(
    viewerId: string | null,
    username: string,
  ): Promise<{ dto: ProfileDto; access: Access } | null> {
    const row = await findByUsername(username);
    if (!row) return null;
    const rel = await relation(viewerId, row.p.userId);
    const access = resolveAccess(
      viewerId,
      {
        userId: row.p.userId,
        accountStatus: row.status,
        onboardingCompleted: row.p.onboardingCompletedAt !== null,
        profileVisibility: row.prefs.profileVisibility as never,
      },
      rel,
    );
    if (access === "none") return null;
    const isSelf = viewerId === row.p.userId;
    const relationship: Relationship | null =
      viewerId && !isSelf
        ? {
            following: rel.viewerFollows === "active",
            requested: rel.viewerFollows === "pending",
            followedBy: rel.targetFollows === "active",
            blocked: rel.blockedByViewer,
            canMessage: contactAllowed(row.prefs.whoCanMessage as never, rel),
            canInvite: contactAllowed(row.prefs.whoCanInvite as never, rel),
          }
        : null;
    const dto: ProfileDto = {
      ...card(row.p),
      access: access === "full" ? "full" : "limited",
      isSelf,
      shareUrl: shareUrl(row.p.handle),
      relationship,
    };
    if (access === "full") {
      const [langs, ints, c] = await Promise.all([
        languagesOf(row.p.userId),
        interestsOf(row.p.userId),
        counts(row.p.userId),
      ]);
      dto.bio = row.p.bio;
      dto.languages = langs;
      dto.interests = ints;
      dto.openTo = row.p.openTo;
      // Country is shown only when the person chose to share it.
      dto.countryCode = row.prefs.locationSharing === "country" ? row.p.countryCode : null;
      dto.voiceIntro =
        row.p.voiceIntroKey && row.p.voiceIntroKind && row.p.voiceIntroSeconds !== null
          ? {
              url: voiceUrl(row.p.handle, row.p.voiceIntroKey) as string,
              seconds: row.p.voiceIntroSeconds,
              kind: row.p.voiceIntroKind as "natural" | "musical",
            }
          : null;
      dto.counts = { followers: c.followers, following: c.following };
      dto.availability = await publicAvailability(db, row.p.userId);
    }
    if (relationship) {
      const inv = await db.execute<{ id: string; sender_id: string }>(
        sql`select id, sender_id from invitations where status = 'pending' and expires_at > now()
            and ((sender_id = ${viewerId} and recipient_id = ${row.p.userId}) or (sender_id = ${row.p.userId} and recipient_id = ${viewerId})) limit 1`,
      );
      const i = inv.rows[0];
      relationship.invitation = i
        ? { id: i.id, direction: i.sender_id === viewerId ? "sent" : "received" }
        : null;
    }
    return { dto, access };
  }

  /** Media bytes for a profile the viewer is allowed to see in full or as a card (avatar only). */
  async function mediaFor(viewerId: string | null, username: string, kind: "avatar" | "voice") {
    const row = await findByUsername(username);
    if (!row) return null;
    const rel = await relation(viewerId, row.p.userId);
    const access = resolveAccess(
      viewerId,
      {
        userId: row.p.userId,
        accountStatus: row.status,
        onboardingCompleted: row.p.onboardingCompletedAt !== null,
        profileVisibility: row.prefs.profileVisibility as never,
      },
      rel,
    );
    if (access === "none" || (kind === "voice" && access !== "full")) return null;
    const key = kind === "avatar" ? row.p.avatarKey : row.p.voiceIntroKey;
    return key ? storage.get(key) : null;
  }

  // ── Lists ──────────────────────────────────────────────────────────────
  const encode = (d: Date, id: string) =>
    Buffer.from(`${d.toISOString()}|${id}`).toString("base64url");
  const decode = (c: string | undefined): { at: string; id: string } | null => {
    if (!c) return null;
    try {
      const [at, id] = Buffer.from(c, "base64url").toString().split("|");
      if (!at || !id || Number.isNaN(Date.parse(at)) || !/^[0-9a-f-]{36}$/.test(id))
        throw new Error();
      return { at, id };
    } catch {
      throw new AppError("VALIDATION_ERROR", "The request is invalid.", [
        { path: "cursor", message: "Invalid cursor." },
      ]);
    }
  };

  async function listPeople(
    viewerId: string | null,
    kind: "followers" | "following" | "requests" | "blocks",
    subjectId: string,
    cursor: string | undefined,
    limit: number,
  ): Promise<Page<PersonCard>> {
    const cur = decode(cursor);
    const other =
      kind === "followers" || kind === "requests" ? sql`f.follower_id` : sql`f.followee_id`;
    const where =
      kind === "followers"
        ? sql`f.followee_id = ${subjectId} and f.status = 'active'`
        : kind === "following"
          ? sql`f.follower_id = ${subjectId} and f.status = 'active'`
          : sql`f.followee_id = ${subjectId} and f.status = 'pending'`;
    const table = kind === "blocks" ? sql`blocks f` : sql`follows f`;
    const otherCol = kind === "blocks" ? sql`f.blocked_id` : other;
    const base = kind === "blocks" ? sql`f.blocker_id = ${subjectId}` : where;
    const visibleToViewer =
      kind === "blocks"
        ? sql`true`
        : sql`
      p.onboarding_completed_at is not null and u.status = 'active'
      and not exists (select 1 from blocks b where (b.blocker_id = ${viewerId} and b.blocked_id = ${otherCol}) or (b.blocker_id = ${otherCol} and b.blocked_id = ${viewerId}))`;
    const res = await db.execute<{
      handle: string;
      display_name: string;
      avatar_key: string | null;
      created_at: Date;
      uid: string;
    }>(sql`
      select p.handle, p.display_name, p.avatar_key, f.created_at, ${otherCol} as uid
      from ${table}
      join profiles p on p.user_id = ${otherCol}
      join users u on u.id = p.user_id
      where ${base} and ${visibleToViewer}
        ${cur ? sql`and (f.created_at, ${otherCol}) < (${cur.at}::timestamptz, ${cur.id}::uuid)` : sql``}
      order by f.created_at desc, ${otherCol} desc
      limit ${limit + 1}`);
    const rows = res.rows.slice(0, limit);
    const last = rows[rows.length - 1];
    return {
      items: rows.map((r) =>
        card({ handle: r.handle, displayName: r.display_name, avatarKey: r.avatar_key }),
      ),
      nextCursor:
        res.rows.length > limit && last ? encode(new Date(last.created_at), last.uid) : null,
    };
  }

  const listInterests = async (): Promise<InterestDto[]> =>
    db
      .select({ slug: interests.slug, label: interests.label })
      .from(interests)
      .orderBy(interests.label);

  // ── Follow / block ─────────────────────────────────────────────────────
  async function follow(viewerId: string, username: string): Promise<"following" | "requested"> {
    const target = await viewProfile(viewerId, username);
    if (!target) throw new AppError("NOT_FOUND", "That person doesn't exist.");
    if (target.dto.isSelf) throw new AppError("VALIDATION_ERROR", "You can't follow yourself.");
    const row = await findByUsername(username);
    if (!row) throw new AppError("NOT_FOUND", "That person doesn't exist.");
    const status = row.prefs.profileVisibility === "followers" ? "pending" : "active";
    const fresh = await db
      .insert(follows)
      .values({ followerId: viewerId, followeeId: row.p.userId, status })
      .onConflictDoNothing()
      .returning({ s: follows.status });
    if (fresh.length)
      await notifierFor(ctx).notify({
        userId: row.p.userId,
        kind: status === "pending" ? "follow_request" : "follow",
        actorId: viewerId,
        dedupeKey: `${status === "pending" ? "freq" : "follow"}:${viewerId}`,
      });
    const [now] = await db
      .select({ s: follows.status })
      .from(follows)
      .where(and(eq(follows.followerId, viewerId), eq(follows.followeeId, row.p.userId)));
    return now?.s === "active" ? "following" : "requested";
  }
  async function unfollow(viewerId: string, username: string): Promise<void> {
    const row = await findByUsername(username);
    if (!row) return; // idempotent, and reveals nothing
    await db
      .delete(follows)
      .where(and(eq(follows.followerId, viewerId), eq(follows.followeeId, row.p.userId)));
  }
  async function answerRequest(meId: string, username: string, accept: boolean): Promise<void> {
    const row = await findByUsername(username);
    if (!row) throw new AppError("NOT_FOUND", "That request doesn't exist.");
    const where = and(
      eq(follows.followerId, row.p.userId),
      eq(follows.followeeId, meId),
      eq(follows.status, "pending"),
    );
    const done = accept
      ? await db
          .update(follows)
          .set({ status: "active" })
          .where(where)
          .returning({ f: follows.followerId })
      : await db.delete(follows).where(where).returning({ f: follows.followerId });
    if (done.length === 0) throw new AppError("NOT_FOUND", "That request doesn't exist.");
  }
  async function block(meId: string, username: string): Promise<void> {
    const row = await findByUsername(username);
    if (!row) throw new AppError("NOT_FOUND", "That person doesn't exist.");
    if (row.p.userId === meId) throw new AppError("VALIDATION_ERROR", "You can't block yourself.");
    await db.transaction(async (tx) => {
      await tx
        .insert(blocks)
        .values({ blockerId: meId, blockedId: row.p.userId })
        .onConflictDoNothing();
      // Blocking severs the connection in both directions.
      await tx.execute(
        sql`delete from follows where (follower_id = ${meId} and followee_id = ${row.p.userId}) or (follower_id = ${row.p.userId} and followee_id = ${meId})`,
      );
      await cancelPendingInvitations(tx, meId, row.p.userId);
    });
    for (const hook of ctx.afterBlock)
      await hook(meId, row.p.userId).catch((e) => ctx.log.error({ err: e }, "afterBlock"));
  }
  async function unblock(meId: string, username: string): Promise<void> {
    const row = await findByUsername(username);
    if (!row) return;
    await db
      .delete(blocks)
      .where(and(eq(blocks.blockerId, meId), eq(blocks.blockedId, row.p.userId)));
  }

  async function updatePreferences(userId: string, patch: Record<string, unknown>): Promise<void> {
    if (Object.keys(patch).length)
      await db.update(userPreferences).set(patch).where(eq(userPreferences.userId, userId));
  }

  return {
    getMe,
    updateProfile,
    changeUsername,
    usernameAvailable,
    completeOnboarding,
    setAvatar,
    removeAvatar,
    setVoiceIntro,
    removeVoiceIntro,
    importVoiceIntro,
    viewProfile,
    mediaFor,
    listPeople,
    listInterests,
    follow,
    unfollow,
    answerRequest,
    block,
    unblock,
    updatePreferences,
    findByUsername,
    relation,
  };
}
export type UserService = ReturnType<typeof createUserService>;
export type { SessionDto };
