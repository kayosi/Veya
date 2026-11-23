import { z } from "zod";
import type { PersonCard, VoiceIntroDto } from "./identity";
import { languageTagSchema } from "./primitives";

/** MEET: discovery, availability and invitations. Rules are enforced by the API; these are the contracts. */

// ── Limits (shared so the UI can show them; the API enforces them) ─────────
export const INVITE_NOTE_MAX = 140;
export const INVITE_EXPIRY_DAYS = 7;
export const INVITES_PER_DAY = 15;
export const INVITES_PER_DAY_NEW_ACCOUNT = 5; // accounts younger than 24 h
export const MAX_PENDING_SENT = 10;
export const COOLDOWN_AFTER_DECLINE_DAYS = 30;
export const COOLDOWN_AFTER_EXPIRY_DAYS = 7;
export const COOLDOWN_AFTER_CANCEL_HOURS = 24;
export const DECLINES_BEFORE_SUSPENSION = 5; // declined invitations within 7 days
export const MAX_AVAILABILITY_TOPICS = 3;
export const AVAILABLE_NOW_MINUTES = [30, 60, 120, 240] as const;
export const DISCOVER_PAGE_MAX = 30;

const FORBIDDEN_INVISIBLE = /[\p{Cc}​-‏‪-‮⁠-⁤⁦-⁩﻿]/u;
const URL_LIKE = /(https?:\/\/|www\.|\b[a-z0-9-]+\.(com|net|org|io|me|co|ly|app|xyz|link)\b)/i;

const interestSlug = z.string().regex(/^[a-z][a-z0-9-]{1,39}$/);

export const inviteNoteSchema = z
  .string()
  .trim()
  .max(INVITE_NOTE_MAX, `Keep it under ${INVITE_NOTE_MAX} characters.`)
  .refine((v) => !FORBIDDEN_INVISIBLE.test(v), "That note contains characters we can't allow.")
  .refine((v) => !URL_LIKE.test(v), "Links aren't allowed in invitations.");

export const sendInvitationSchema = z
  .object({
    username: z.string().min(1).max(40),
    note: inviteNoteSchema.optional(),
    topic: interestSlug.optional(),
  })
  .strict();

export const invitationBoxSchema = z.enum(["received", "sent", "accepted"]);
export type InvitationBox = z.infer<typeof invitationBoxSchema>;

/** Query string lists are comma-separated: ?interest=music,football */
const csv = (item: z.ZodType<string>, max: number) =>
  z
    .string()
    .max(400)
    .transform((s) =>
      s
        .split(",")
        .map((x) => x.trim())
        .filter(Boolean),
    )
    .refine((l) => l.length <= max, `At most ${max} values.`)
    .refine((l) => l.every((x) => item.safeParse(x).success), "Invalid value.");

export const discoverQuerySchema = z
  .object({
    language: csv(languageTagSchema, 5).optional(),
    interest: csv(interestSlug, 5).optional(),
    topic: interestSlug.optional(),
    country: z
      .string()
      .regex(/^[A-Za-z]{2}$/)
      .optional(),
    availableNow: z.enum(["true", "false"]).optional(),
    openToGroups: z.enum(["true", "false"]).optional(),
    includeFollowing: z.enum(["true", "false"]).optional(),
    cursor: z.string().max(200).optional(),
    limit: z.coerce.number().int().min(1).max(DISCOVER_PAGE_MAX).optional(),
  })
  .strict();
export type DiscoverQuery = z.infer<typeof discoverQuerySchema>;

export const updateAvailabilitySchema = z
  .object({
    /** The consent switch. While false, none of the other fields is visible to anyone or used for matching. */
    shared: z.boolean(),
    openToMeeting: z.boolean(),
    openToGroups: z.boolean(),
    topics: z.array(interestSlug).max(MAX_AVAILABILITY_TOPICS),
    /** Minutes from now (it switches itself off). null = not available right now. */
    availableNowMinutes: z.union([
      z.literal(null),
      z.union([z.literal(30), z.literal(60), z.literal(120), z.literal(240)]),
    ]),
    /** Languages I'd like to meet people in. Empty = the languages on my profile. */
    preferredLanguages: z.array(languageTagSchema).max(8),
    /** Prefer people from my country. Only works when both of us choose to show our country. */
    preferSameCountry: z.boolean(),
  })
  .partial()
  .strict();

// ── Responses ──────────────────────────────────────────────────────────
export interface AvailabilityDto {
  shared: boolean;
  openToMeeting: boolean;
  openToGroups: boolean;
  topics: string[];
  /** ISO time the "available now" signal switches off, or null. */
  availableUntil: string | null;
  preferredLanguages: string[];
  preferSameCountry: boolean;
}
/** What other people may see. Only ever produced when the person chose to share. */
export interface PublicAvailability {
  openToMeeting: boolean;
  openToGroups: boolean;
  topics: string[];
  availableNow: boolean;
}

export type ReasonCode =
  | "shared_interests"
  | "shared_languages"
  | "mutual_connections"
  | "topic_match"
  | "available_now"
  | "open_to_meeting"
  | "open_to_groups"
  | "same_country"
  | "new_member";
/** Why someone was suggested. The UI turns codes into sentences. */
export interface Reason {
  code: ReasonCode;
  /** Interest slugs, language tags or a count, depending on the code. */
  items?: string[];
  count?: number;
}

export type InvitationStatus = "pending" | "accepted" | "declined" | "cancelled" | "expired";
export interface InvitationState {
  id: string;
  direction: "sent" | "received";
  status: InvitationStatus;
}

export interface DiscoverCard extends PersonCard {
  bio: string | null;
  languages: string[];
  interests: string[];
  sharedInterests: string[];
  sharedLanguages: string[];
  countryCode: string | null;
  voiceIntro: VoiceIntroDto | null;
  availability: PublicAvailability | null;
  reasons: Reason[];
  following: boolean;
  requested: boolean;
  canInvite: boolean;
  invitation: InvitationState | null;
}

export interface InvitationDto {
  id: string;
  status: InvitationStatus;
  direction: "sent" | "received";
  person: PersonCard;
  note: string | null;
  topic: string | null;
  /** The public post this invitation continues, if it came from one. */
  contextPostId: string | null;
  createdAt: string;
  expiresAt: string;
  respondedAt: string | null;
}
