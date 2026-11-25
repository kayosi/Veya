import { z } from "zod";
import { slugSchema } from "./community";
import type { PersonCard } from "./identity";
import { clientIdSchema } from "./talk";

/** EXPRESS module: public posts (voice, musical voice, text, video) and replies. */

export const POST_TEXT_MAX = 1000;
export const CAPTION_MAX = 300;
export const MAX_POST_VOICE_SECONDS = 180;
export const MAX_REPLY_VOICE_SECONDS = 60;
export const MAX_VIDEO_SECONDS = 60;
export const MAX_VIDEO_BYTES = 60 * 1024 * 1024;
export const MAX_POST_IMAGE_BYTES = 8 * 1024 * 1024;
export const REPLY_TEXT_MAX = 500;

export const AUDIENCES = ["public", "followers", "private"] as const;
export type Audience = (typeof AUDIENCES)[number];
export const audienceSchema = z.enum(AUDIENCES);

/** Who may reply to a top-level post. The author can always reply to their own thread. */
export const REPLY_POLICIES = ["everyone", "followers", "nobody"] as const;
export type ReplyPolicy = (typeof REPLY_POLICIES)[number];
export const replyPolicySchema = z.enum(REPLY_POLICIES);

/** A small, deliberately positive set. There is no dislike or anger reaction: they invite pile-ons. */
export const REACTIONS = ["like", "love", "laugh", "moved"] as const;
export type ReactionKind = (typeof REACTIONS)[number];
export const reactionSchema = z.object({ kind: z.enum(REACTIONS) }).strict();
export const REACTION_LABEL: Record<ReactionKind, string> = {
  like: "Like",
  love: "Love",
  laugh: "Made me laugh",
  moved: "Moved me",
};

const FORBIDDEN = /[\p{Cc}​-‏‪-‮⁠-⁤⁦-⁩﻿]/u;
// biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting control characters is the point
const BODY_FORBIDDEN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f​-‏‪-‮⁠-⁤⁦-⁩﻿]/u;

const text = (max: number) =>
  z
    .string()
    .trim()
    .min(1, "Write something first.")
    .max(max, `Keep it under ${max} characters.`)
    .refine((v) => !BODY_FORBIDDEN.test(v), "That contains characters we can't accept.");
export const captionSchema = z
  .string()
  .trim()
  .max(CAPTION_MAX, `Keep it under ${CAPTION_MAX} characters.`)
  .refine(
    (v) => !FORBIDDEN.test(v.replace(/[\n\t]/g, " ")),
    "That contains characters we can't accept.",
  );

export const createTextPostSchema = z
  .object({
    body: text(POST_TEXT_MAX),
    audience: audienceSchema.default("public"),
    clientId: clientIdSchema,
    /** Save without publishing. Drafts are visible only to their author. */
    draft: z.boolean().default(false),
    replyPolicy: replyPolicySchema.default("everyone"),
    /** Ask people to answer with their voice. */
    challenge: z.boolean().default(false),
    /** Post into this community instead of a personal audience (members only). */
    community: slugSchema.optional(),
  })
  .strict();
export const updatePostSchema = z
  .object({
    /** Text of a text post, or the caption of a voice/video post (may be cleared with ""). */
    body: z.string().trim().max(POST_TEXT_MAX).optional(),
    audience: audienceSchema.optional(),
    replyPolicy: replyPolicySchema.optional(),
  })
  .strict()
  .refine(
    (v) => v.body !== undefined || v.audience !== undefined || v.replyPolicy !== undefined,
    "Nothing to change.",
  );
const flag = z
  .enum(["true", "false"])
  .transform((v) => v === "true")
  .optional();
export const importVoicePostSchema = z
  .object({
    savedId: z.string().regex(/^[0-9a-f]{32}$/),
    clientId: clientIdSchema,
    audience: audienceSchema.default("public"),
    caption: captionSchema.optional(),
    replyPolicy: replyPolicySchema.default("everyone"),
    challenge: z.boolean().default(false),
    /** Let others open the studio with this post's musical settings. Off unless the author opts in. */
    shareStyle: z.boolean().default(false),
    community: slugSchema.optional(),
  })
  .strict();
/** Public replies cannot carry links: the most common way comment sections are used for spam and scams. */
export const LINK_LIKE =
  /(https?:\/\/|www\.|\b[a-z0-9-]+\.(com|net|org|io|me|co|ly|app|xyz|link|ru|cn|top|info|biz)\b)/i;
export const createReplyTextSchema = z
  .object({
    body: text(REPLY_TEXT_MAX).refine(
      (v) => !LINK_LIKE.test(v),
      "Links aren't allowed in replies.",
    ),
    clientId: clientIdSchema,
  })
  .strict();

/** The musical settings of a voice post, shared only if its author chose to let others reuse them. */
export interface VoiceStyle {
  mode: string;
  params: Record<string, number | string | boolean>;
}
export const importVoiceReplySchema = z
  .object({ savedId: z.string().regex(/^[0-9a-f]{32}$/), clientId: clientIdSchema })
  .strict();
/** Query string of the multipart upload routes. */
export const uploadQuerySchema = z.object({
  clientId: clientIdSchema,
  audience: audienceSchema.default("public"),
  caption: captionSchema.optional(),
  replyPolicy: replyPolicySchema.default("everyone"),
  challenge: flag,
  community: slugSchema.optional(),
});
export const feedQuerySchema = z.object({
  /** latest: public posts · following: people you follow (and their reposts) · user · mine ·
   *  active: public conversations with several people replying lately · challenges: open voice prompts. */
  scope: z
    .enum(["latest", "following", "user", "mine", "active", "challenges", "community"])
    .default("latest"),
  /** With scope=community: which community. */
  community: slugSchema.optional(),
  /** Only this kind of post. "musical" is a voice post made musical; "voice" is natural voice. */
  kind: z.enum(["all", "voice", "musical", "text", "video"]).default("all"),
  /** Only posts with this hashtag (without the #). */
  tag: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[\p{L}\p{N}_]{2,40}$/u)
    .optional(),
  username: z.string().min(1).max(40).optional(),
  cursor: z.string().max(512).optional(),
  limit: z.coerce.number().int().min(1).max(30).default(15),
});

export type PostKind = "text" | "voice" | "video";
export type PostStatus = "draft" | "processing" | "published" | "failed";

export interface PostDto {
  id: string;
  kind: PostKind;
  author: PersonCard;
  mine: boolean;
  /** Text posts: the text. Voice and video: the caption. */
  body: string | null;
  /** Only shown to the author. */
  audience: Audience | null;
  status: PostStatus;
  /** Why processing failed, shown to the author only. */
  failure: string | null;
  voice: { url: string; seconds: number; kind: "natural" | "musical" } | null;
  video: {
    url: string;
    thumbUrl: string;
    seconds: number;
    width: number;
    height: number;
  } | null;
  image: { url: string } | null;
  parentId: string | null;
  replyCount: number;
  createdAt: string;
  publishedAt: string | null;
  editedAt: string | null;
  /** False when the author limited who may reply, or the post isn't published. */
  canReply: boolean;
  /** Top-level posts only. */
  replyPolicy: ReplyPolicy | null;
  /** An invitation to answer with a voice reply. */
  challenge: boolean;
  /** Set when the post belongs to a community (it is then visible only as that community allows). */
  community: { slug: string; name: string } | null;
  /** Counts per reaction (people who are blocked or no longer active are not counted). */
  reactions: Record<ReactionKind, number>;
  myReaction: ReactionKind | null;
  reposts: number;
  iReposted: boolean;
  /** Set when this item reached the feed because someone you can see shared it. */
  repostedBy: PersonCard | null;
  /** Whether the viewer already follows the author (null for your own posts and signed-out viewers). */
  authorFollowing: "following" | "requested" | "none" | null;
  /** The author allowed others to reuse this post's musical style. */
  styleShared: boolean;
}
export interface FeedPage {
  posts: PostDto[];
  nextCursor: string | null;
}
export interface RepliesPage {
  replies: PostDto[];
  nextCursor: string | null;
}

export interface ReactorsPage {
  people: (PersonCard & { kind: ReactionKind })[];
  nextCursor: string | null;
}
/** Result of "continue this privately". */
export type ContinueResult =
  | { kind: "conversation"; conversationId: string }
  | { kind: "invitation"; invitationId: string; status: string };
export const continueSchema = z
  .object({
    note: z
      .string()
      .trim()
      .max(140)
      .refine((v) => !LINK_LIKE.test(v), "Links aren't allowed in invitations.")
      .optional(),
  })
  .strict();
