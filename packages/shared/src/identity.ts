import { z } from "zod";
import { countryCodeSchema, languageTagSchema } from "./primitives";

/**
 * Identity contract shared by the API (authoritative) and the web app (convenience only).
 * Client-side validation is never a control: the API re-validates everything with these same schemas.
 */

// ── Limits ───────────────────────────────────────────────────────────────
export const PASSWORD_MIN = 10;
export const PASSWORD_MAX = 128;
export const BIO_MAX = 280;
export const DISPLAY_NAME_MAX = 60;
export const MAX_LANGUAGES = 8;
export const MAX_INTERESTS = 10;
export const MAX_VOICE_INTRO_SECONDS = 45;
export const MIN_AGE_YEARS = 16; // Legal review needed per launch market (docs/identity.md).
export const TERMS_VERSION = "2026-11-draft";
export const USERNAME_CHANGE_COOLDOWN_DAYS = 30;

export const OPEN_TO = [
  "friendship",
  "cultural_exchange",
  "language_practice",
  "shared_interests",
  "learning",
  "meaningful_conversations",
  "entertainment",
] as const;

// ── Primitive schemas ────────────────────────────────────────────────────
/** Zero-width, control and bidirectional-override characters: used to spoof names. */
const UNSAFE_TEXT = /[\p{Cc}​-‏‪-‮⁠-⁤⁦-⁩﻿]/u;
const UNSAFE_TEXT_ALLOW_NEWLINE = /[\p{Cc}​-‏‪-‮⁠-⁤⁦-⁩﻿]/u;

export const usernameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(
    /^[a-z][a-z0-9_]{2,29}$/,
    "3–30 characters: lowercase letters, numbers and underscores, starting with a letter.",
  );

export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(254)
  .pipe(z.email("Enter a valid email address."));

export const passwordSchema = z
  .string()
  .min(PASSWORD_MIN, `Use at least ${PASSWORD_MIN} characters.`)
  .max(PASSWORD_MAX, `Use at most ${PASSWORD_MAX} characters.`);

export const displayNameSchema = z
  .string()
  .normalize("NFC")
  .trim()
  .min(1, "Enter a name.")
  .max(DISPLAY_NAME_MAX)
  .refine((v) => !UNSAFE_TEXT.test(v), "That name contains characters we can't allow.");

export const bioSchema = z
  .string()
  .normalize("NFC")
  .trim()
  .max(BIO_MAX)
  .refine(
    (v) => !UNSAFE_TEXT_ALLOW_NEWLINE.test(v.replace(/\n/g, "")),
    "The bio contains characters we can't allow.",
  );

export const timeZoneSchema = z
  .string()
  .max(64)
  .refine((tz) => {
    try {
      new Intl.DateTimeFormat("en", { timeZone: tz });
      return true;
    } catch {
      return false;
    }
  }, "Unknown time zone.");

const audience = z.enum(["everyone", "following", "nobody"]);

// ── Requests ─────────────────────────────────────────────────────────────
export const registerSchema = z.object({
  email: emailSchema,
  password: passwordSchema,
  username: usernameSchema,
  displayName: displayNameSchema,
  ageConfirmed: z.literal(true, { error: `You must confirm you are at least ${MIN_AGE_YEARS}.` }),
  acceptTerms: z.literal(true, { error: "You must accept the terms to continue." }),
});
export const loginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1).max(PASSWORD_MAX),
});
export const tokenSchema = z.object({ token: z.string().min(20).max(200) });
export const emailOnlySchema = z.object({ email: emailSchema });
export const resetPasswordSchema = z.object({
  token: z.string().min(20).max(200),
  password: passwordSchema,
});
export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(PASSWORD_MAX),
  newPassword: passwordSchema,
});
export const changeEmailSchema = z.object({
  newEmail: emailSchema,
  password: z.string().min(1).max(PASSWORD_MAX),
});
export const passwordConfirmSchema = z.object({ password: z.string().min(1).max(PASSWORD_MAX) });

export const updateProfileSchema = z
  .object({
    displayName: displayNameSchema,
    bio: bioSchema.nullable(),
    primaryLanguage: languageTagSchema,
    languages: z.array(languageTagSchema).max(MAX_LANGUAGES),
    interests: z.array(z.string().regex(/^[a-z][a-z0-9-]{1,39}$/)).max(MAX_INTERESTS),
    openTo: z.array(z.enum(OPEN_TO)).max(OPEN_TO.length),
    countryCode: countryCodeSchema.nullable(),
    timeZone: timeZoneSchema.nullable(),
  })
  .partial()
  .strict();

export const updateUsernameSchema = z.object({ username: usernameSchema });

export const updatePreferencesSchema = z
  .object({
    whoCanMessage: audience,
    whoCanInvite: audience,
    discoveryVisibility: z.enum(["everyone", "hidden"]),
    profileVisibility: z.enum(["public", "members", "followers"]),
    locationSharing: z.enum(["off", "country"]),
    notifyNewFollower: z.boolean(),
    notifyFollowRequest: z.boolean(),
    notifyMessages: z.boolean(),
    /** Show others when I've read their messages, and see when they've read mine. */
    sendReadReceipts: z.boolean(),
    notifyInvites: z.boolean(),
    notifyProductEmail: z.boolean(),
    notifyReactions: z.boolean(),
    notifyReplies: z.boolean(),
    notifyMentions: z.boolean(),
    notifyCommunity: z.boolean(),
    /** A gentle, rare reminder about something concrete (an unanswered invitation). Off unless chosen. */
    notifyReminders: z.boolean(),
    /** Don't record impressions, plays, profile visits or return visits for me. */
    analyticsOptOut: z.boolean(),
  })
  .partial()
  .strict();

export const importVoiceIntroSchema = z.object({ savedId: z.string().regex(/^[0-9a-f]{32}$/) });

// ── Responses (types only; the API is the source of truth) ───────────────
export type Preferences =
  z.infer<typeof updatePreferencesSchema> extends infer P
    ? { [K in keyof P]-?: NonNullable<P[K]> }
    : never;

export interface VoiceIntroDto {
  url: string;
  seconds: number;
  kind: "natural" | "musical";
}
export interface PersonCard {
  username: string;
  displayName: string;
  avatarUrl: string | null;
}
export interface MeDto {
  id: string;
  email: string;
  emailVerified: boolean;
  status: "active" | "pending_deletion";
  deletionScheduledFor: string | null;
  onboardingCompleted: boolean;
  profile: {
    username: string;
    displayName: string;
    bio: string | null;
    primaryLanguage: string | null;
    languages: string[];
    interests: string[];
    openTo: string[];
    countryCode: string | null;
    timeZone: string | null;
    avatarUrl: string | null;
    voiceIntro: VoiceIntroDto | null;
    shareUrl: string;
  };
  counts: { followers: number; following: number; pendingRequests: number };
  preferences: Preferences;
}
export interface Relationship {
  following: boolean;
  requested: boolean;
  followedBy: boolean;
  blocked: boolean;
  canMessage: boolean;
  canInvite: boolean;
  /** A live (pending) invitation between us, if any. Present only when relevant to the viewer. */
  invitation?: { id: string; direction: "sent" | "received" } | null;
}
export interface ProfileDto extends PersonCard {
  /** limited = only the card is visible because of the person's privacy settings. */
  access: "full" | "limited";
  isSelf: boolean;
  bio?: string | null;
  languages?: string[];
  interests?: string[];
  openTo?: string[];
  countryCode?: string | null;
  voiceIntro?: VoiceIntroDto | null;
  /** Present only if this person chose to share their availability. */
  availability?: {
    openToMeeting: boolean;
    openToGroups: boolean;
    topics: string[];
    availableNow: boolean;
  } | null;
  counts?: { followers: number; following: number };
  shareUrl: string;
  relationship: Relationship | null;
}
export interface SessionDto {
  id: string;
  createdAt: string;
  lastSeenAt: string;
  userAgent: string | null;
  ipHint: string | null;
  current: boolean;
}
export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}
export interface InterestDto {
  slug: string;
  label: string;
}
