import { z } from "zod";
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
  })
  .strict();
export const updatePostSchema = z
  .object({
    /** Text of a text post, or the caption of a voice/video post (may be cleared with ""). */
    body: z.string().trim().max(POST_TEXT_MAX).optional(),
    audience: audienceSchema.optional(),
  })
  .strict()
  .refine((v) => v.body !== undefined || v.audience !== undefined, "Nothing to change.");
export const importVoicePostSchema = z
  .object({
    savedId: z.string().regex(/^[0-9a-f]{32}$/),
    clientId: clientIdSchema,
    audience: audienceSchema.default("public"),
    caption: captionSchema.optional(),
  })
  .strict();
export const createReplyTextSchema = z
  .object({ body: text(REPLY_TEXT_MAX), clientId: clientIdSchema })
  .strict();
export const importVoiceReplySchema = z
  .object({ savedId: z.string().regex(/^[0-9a-f]{32}$/), clientId: clientIdSchema })
  .strict();
/** Query string of the multipart upload routes. */
export const uploadQuerySchema = z.object({
  clientId: clientIdSchema,
  audience: audienceSchema.default("public"),
  caption: captionSchema.optional(),
});
export const feedQuerySchema = z.object({
  scope: z.enum(["latest", "following", "user", "mine"]).default("latest"),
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
  canReply: boolean;
}
export interface FeedPage {
  posts: PostDto[];
  nextCursor: string | null;
}
export interface RepliesPage {
  replies: PostDto[];
  nextCursor: string | null;
}
