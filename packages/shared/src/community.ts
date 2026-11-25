import { z } from "zod";

/** COMMUNITIES: topic-based places with members, moderators and rules. */

export const COMMUNITY_KINDS = ["community", "space"] as const;
export type CommunityKind = (typeof COMMUNITY_KINDS)[number];
export const COMMUNITY_ACCESS = ["public", "private"] as const;
export type CommunityAccess = (typeof COMMUNITY_ACCESS)[number];
export const COMMUNITY_ROLES = ["owner", "moderator", "member"] as const;
export type CommunityRole = (typeof COMMUNITY_ROLES)[number];
/** active: a member · pending: asked to join · invited: a moderator invited them · banned · left */
export const COMMUNITY_MEMBER_STATUSES = [
  "active",
  "pending",
  "invited",
  "banned",
  "left",
] as const;
export type CommunityMemberStatus = (typeof COMMUNITY_MEMBER_STATUSES)[number];

/** Size limits. A space is deliberately small so a conversation can stay human. */
export const MAX_MEMBERS: Record<CommunityKind, number> = { community: 2000, space: 100 };
export const MAX_TOPICS = 5;
export const MAX_RULES = 10;
export const MAX_OWNED_COMMUNITIES = 10;
export const MAX_COMMUNITIES_PER_DAY = 3;

export const slugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9][a-z0-9-]{2,39}$/, "Use 3–40 letters, numbers or hyphens.");
const topicSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[\p{L}\p{N}_]{2,40}$/u, "Topics are single words (letters, numbers, underscores).");
export const ruleSchema = z
  .object({ title: z.string().trim().min(2).max(60), body: z.string().trim().max(300).default("") })
  .strict();
const nameSchema = z.string().trim().min(3).max(60);
const descriptionSchema = z.string().trim().max(500);

export const createCommunitySchema = z
  .object({
    slug: slugSchema,
    name: nameSchema,
    description: descriptionSchema.default(""),
    access: z.enum(COMMUNITY_ACCESS).default("public"),
    kind: z.enum(COMMUNITY_KINDS).default("community"),
    topics: z.array(topicSchema).max(MAX_TOPICS).default([]),
    rules: z.array(ruleSchema).max(MAX_RULES).default([]),
  })
  .strict();
export const updateCommunitySchema = z
  .object({
    name: nameSchema,
    description: descriptionSchema,
    access: z.enum(COMMUNITY_ACCESS),
    topics: z.array(topicSchema).max(MAX_TOPICS),
    rules: z.array(ruleSchema).max(MAX_RULES),
  })
  .partial()
  .strict()
  .refine((v) => Object.keys(v).length > 0, "Nothing to change.");

export const communityListQuerySchema = z.object({
  /** mine: communities I belong to · discover: public ones I could join · (q) search by name/topic */
  scope: z.enum(["mine", "discover"]).default("discover"),
  q: z.string().trim().min(2).max(60).optional(),
  topic: topicSchema.optional(),
  cursor: z.string().max(256).optional(),
  limit: z.coerce.number().int().min(1).max(30).default(15),
});
export const memberListQuerySchema = z.object({
  /** members (default) · requests: people asking to join · invited · banned (moderators only) */
  view: z.enum(["members", "requests", "invited", "banned"]).default("members"),
  cursor: z.string().max(256).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(30),
});
export const inviteMemberSchema = z.object({ username: z.string().trim().min(1).max(40) }).strict();
export const setMemberRoleSchema = z.object({ role: z.enum(["moderator", "member"]) }).strict();
export const reasonSchema = z.object({ reason: z.string().trim().min(2).max(200) }).strict();
export const removePostSchema = reasonSchema;
export const banMemberSchema = z
  .object({ reason: z.string().trim().max(200).default("") })
  .strict();
export const memberSettingsSchema = z
  .object({ notifyDiscussions: z.boolean() })
  .partial()
  .strict()
  .refine((v) => Object.keys(v).length > 0, "Nothing to change.");
export const modLogQuerySchema = z.object({
  cursor: z.string().max(256).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(30),
});

export interface CommunityRule {
  title: string;
  body: string;
}
/** What the viewer is to this community. */
export interface MyMembership {
  role: CommunityRole | null;
  status: CommunityMemberStatus | null;
  notifyDiscussions: boolean;
}
export interface CommunityDto {
  slug: string;
  name: string;
  description: string;
  kind: CommunityKind;
  access: CommunityAccess;
  topics: string[];
  memberCount: number;
  maxMembers: number;
  /** Visible to members (and everyone for public communities). Hidden for non-members of private ones. */
  rules: CommunityRule[] | null;
  createdAt: string;
  me: MyMembership;
  /** Private communities show non-members only this card; discussions and people stay hidden. */
  canView: boolean;
  canPost: boolean;
  canModerate: boolean;
}
export interface CommunityCard {
  slug: string;
  name: string;
  description: string;
  kind: CommunityKind;
  access: CommunityAccess;
  topics: string[];
  memberCount: number;
  me: MyMembership;
}
export interface CommunitiesPage {
  items: CommunityCard[];
  nextCursor: string | null;
}
export interface CommunityMemberDto {
  username: string;
  displayName: string;
  avatarUrl: string | null;
  role: CommunityRole;
  status: CommunityMemberStatus;
  since: string;
}
export interface CommunityMembersPage {
  items: CommunityMemberDto[];
  nextCursor: string | null;
}
export type ModAction =
  | "remove_post"
  | "ban"
  | "unban"
  | "remove_member"
  | "promote"
  | "demote"
  | "approve"
  | "deny"
  | "transfer"
  | "edit";
export interface ModLogEntry {
  id: string;
  action: ModAction;
  actor: { username: string; displayName: string } | null;
  target: { username: string; displayName: string } | null;
  note: string;
  at: string;
}
export interface ModLogPage {
  items: ModLogEntry[];
  nextCursor: string | null;
}
