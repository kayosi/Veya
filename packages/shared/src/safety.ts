import { z } from "zod";
import { REPORT_REASONS, type ReportReason } from "./talk";

/** What a restriction stops. Everything else keeps working. */
export const RESTRICTION_SCOPES = ["posting", "messaging", "calls", "invitations"] as const;
export type RestrictionScope = (typeof RESTRICTION_SCOPES)[number];

export type ReportPriority = "normal" | "high" | "urgent";
/** Reports about children, threats, self-harm or someone's voice used without consent are read first. */
export const reportPriority = (reason: ReportReason): ReportPriority =>
  reason === "underage" ||
  reason === "violence_or_threats" ||
  reason === "self_harm" ||
  reason === "non_consensual_recording"
    ? "urgent"
    : reason === "impersonation" || reason === "voice_impersonation" || reason === "sexual_content"
      ? "high"
      : "normal";

const reason = z.string().trim().min(5).max(300);
const note = z.string().trim().max(1000).optional();

/** The decision a moderator takes on a report. */
export const resolveReportSchema = z.discriminatedUnion("outcome", [
  z.object({ outcome: z.literal("dismiss"), note }).strict(),
  z.object({ outcome: z.literal("warn"), publicReason: reason, note }).strict(),
  z.object({ outcome: z.literal("remove_content"), publicReason: reason, note }).strict(),
  z
    .object({
      outcome: z.literal("restrict"),
      scope: z.enum(RESTRICTION_SCOPES),
      days: z.number().int().min(1).max(90),
      publicReason: reason,
      note,
    })
    .strict(),
  z
    .object({
      outcome: z.literal("suspend"),
      /** Omit for an indefinite suspension (admins only). */
      days: z.number().int().min(1).max(365).optional(),
      publicReason: reason,
      note,
    })
    .strict(),
]);
export type ResolveReportInput = z.infer<typeof resolveReportSchema>;

export const staffReportsQuerySchema = z
  .object({
    status: z.enum(["open", "reviewed", "actioned", "dismissed"]).default("open"),
    cursor: z.string().max(200).optional(),
    limit: z.coerce.number().int().min(1).max(50).default(25),
  })
  .strict();

export const appealCreateSchema = z
  .object({
    actionId: z.uuid(),
    message: z.string().trim().min(10).max(1000),
  })
  .strict();
/** For a suspended person, who cannot sign in: they prove who they are with their credentials. */
export const suspendedAppealSchema = z
  .object({
    email: z.email().max(254),
    password: z.string().min(1).max(200),
    message: z.string().trim().min(10).max(1000),
  })
  .strict();
export const decideAppealSchema = z
  .object({
    decision: z.enum(["uphold", "overturn"]),
    /** Shown to the person. */
    note: z.string().trim().min(5).max(500),
  })
  .strict();

export type ModerationKind = "warn" | "restrict" | "suspend" | "remove_content";
export interface AppealDto {
  id: string;
  status: "open" | "upheld" | "overturned";
  message: string;
  decisionNote: string | null;
  createdAt: string;
  decidedAt: string | null;
}
export interface ModerationActionDto {
  id: string;
  kind: ModerationKind;
  scope: RestrictionScope | null;
  /** Plain words, written for the person. */
  reason: string;
  expiresAt: string | null;
  /** Still in force. */
  active: boolean;
  reversed: boolean;
  createdAt: string;
  /** They may still appeal this decision (one appeal each, within 30 days). */
  canAppeal: boolean;
  appeal: AppealDto | null;
}
export interface StandingDto {
  suspended: boolean;
  actions: ModerationActionDto[];
}

export interface ReportQueueItem {
  id: string;
  target: "user" | "message" | "conversation" | "post";
  reason: ReportReason;
  priority: ReportPriority;
  status: "open" | "reviewed" | "actioned" | "dismissed";
  targetUsername: string | null;
  hasEvidenceAudio: boolean;
  /** Reports about the same person so far. */
  reportsAboutPerson: number;
  createdAt: string;
}
export interface ReportDetail extends ReportQueueItem {
  details: string | null;
  snapshot: Record<string, unknown> | null;
  postId: string | null;
  priorActions: { kind: ModerationKind; createdAt: string; reason: string }[];
}
export interface StaffAppealItem {
  id: string;
  message: string;
  createdAt: string;
  username: string;
  action: { id: string; kind: ModerationKind; reason: string; actorIsYou: boolean };
}
export type { ReportReason };
export { REPORT_REASONS };
