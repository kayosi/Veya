import type {
  AppealDto,
  ReportDetail,
  ReportQueueItem,
  ResolveReportInput,
  StaffAppealItem,
  StandingDto,
} from "@veya/shared";
import { API_URL } from "./api-client";
import { call } from "./identity-client";

const who = (u: string) => encodeURIComponent(u);

export const safetyApi = {
  mutes: () => call<{ items: { username: string; displayName: string }[] }>("GET", "/v1/me/mutes"),
  mute: (u: string) => call<void>("PUT", `/v1/users/${who(u)}/mute`),
  unmute: (u: string) => call<void>("DELETE", `/v1/users/${who(u)}/mute`),
  standing: () => call<StandingDto>("GET", "/v1/me/standing"),
  appeal: (actionId: string, message: string) =>
    call<{ appeal: AppealDto }>("POST", "/v1/me/appeals", { actionId, message }),
  appealSuspended: (email: string, password: string, message: string) =>
    call<{ ok: true }>("POST", "/v1/appeals/suspended", { email, password, message }),
};

export const staffApi = {
  me: () => call<{ role: "moderator" | "admin" | null }>("GET", "/v1/staff/me"),
  reports: (cursor?: string | null) =>
    call<{ items: ReportQueueItem[]; nextCursor: string | null }>(
      "GET",
      `/v1/staff/reports?limit=25${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
    ),
  report: (id: string) => call<ReportDetail>("GET", `/v1/staff/reports/${who(id)}`),
  /** Same-origin cookie auth: the audio element can play it directly. */
  audioUrl: (id: string) => `${API_URL}/v1/staff/reports/${who(id)}/audio`,
  resolve: (id: string, body: ResolveReportInput) =>
    call<{ status: string }>("POST", `/v1/staff/reports/${who(id)}/resolve`, body),
  appeals: () => call<{ items: StaffAppealItem[] }>("GET", "/v1/staff/appeals"),
  decide: (id: string, decision: "uphold" | "overturn", note: string) =>
    call<void>("POST", `/v1/staff/appeals/${who(id)}/decide`, { decision, note }),
};
