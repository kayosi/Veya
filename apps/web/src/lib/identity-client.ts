import type {
  AvailabilityDto,
  DiscoverCard,
  InterestDto,
  InvitationBox,
  InvitationDto,
  MeDto,
  Page,
  PersonCard,
  Preferences,
  ProfileDto,
  SessionDto,
} from "@veya/shared";
import { API_URL } from "./api-client";

/** Error shape for every identity call. `fields` maps a form field name to its message. */
export class IdentityError extends Error {
  readonly kind: "network" | "timeout" | "api";
  readonly status: number | undefined;
  readonly code: string | undefined;
  readonly fields: Record<string, string>;
  constructor(
    kind: IdentityError["kind"],
    message: string,
    extra: { status?: number; code?: string; fields?: Record<string, string> } = {},
  ) {
    super(message);
    this.name = "IdentityError";
    this.kind = kind;
    this.status = extra.status;
    this.code = extra.code;
    this.fields = extra.fields ?? {};
  }
}

interface ErrorBody {
  error?: { code?: string; message?: string; issues?: { path?: string; message?: string }[] };
}

export async function call<T>(
  method: string,
  path: string,
  body?: unknown,
  timeoutMs = 15_000,
): Promise<T> {
  const isForm = typeof FormData !== "undefined" && body instanceof FormData;
  const timeout = AbortSignal.timeout(timeoutMs);
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, {
      method,
      // The session is an HttpOnly cookie: the browser attaches it, scripts never see it.
      credentials: "include",
      headers: {
        accept: "application/json",
        ...(body !== undefined && !isForm ? { "content-type": "application/json" } : {}),
      },
      body: body === undefined ? undefined : isForm ? (body as FormData) : JSON.stringify(body),
      signal: timeout,
    });
  } catch {
    if (timeout.aborted)
      throw new IdentityError(
        "timeout",
        "That took too long. Check your connection and try again.",
      );
    throw new IdentityError(
      "network",
      "We couldn't reach VEYA. Check your connection and try again.",
    );
  }
  if (res.status === 204) return undefined as T;
  let json: unknown;
  try {
    json = await res.json();
  } catch {
    json = undefined;
  }
  if (!res.ok) {
    const e = (json as ErrorBody | undefined)?.error;
    const fields: Record<string, string> = {};
    for (const i of e?.issues ?? [])
      if (i.path && i.message && !fields[i.path]) fields[i.path] = i.message;
    throw new IdentityError("api", e?.message ?? "Something went wrong. Please try again.", {
      status: res.status,
      code: e?.code,
      fields,
    });
  }
  return json as T;
}

/** URL for a media path returned by the API (always relative, always served with access checks). */
export const mediaSrc = (path: string | null | undefined): string | undefined =>
  path ? `${API_URL}${path}` : undefined;

export interface RegisterInput {
  email: string;
  password: string;
  username: string;
  displayName: string;
  ageConfirmed: boolean;
  acceptTerms: boolean;
}
export type ProfilePatch = Partial<{
  displayName: string;
  bio: string | null;
  primaryLanguage: string;
  languages: string[];
  interests: string[];
  openTo: string[];
  countryCode: string | null;
  timeZone: string | null;
}>;

export const idApi = {
  register: (b: RegisterInput) => call<{ status: string }>("POST", "/v1/auth/register", b),
  verifyEmail: (token: string) => call<void>("POST", "/v1/auth/verify-email", { token }),
  resendVerification: (email: string) =>
    call<unknown>("POST", "/v1/auth/resend-verification", { email }),
  login: (email: string, password: string) =>
    call<{ user: MeDto }>("POST", "/v1/auth/login", { email, password }),
  logout: () => call<void>("POST", "/v1/auth/logout"),
  forgotPassword: (email: string) => call<unknown>("POST", "/v1/auth/forgot-password", { email }),
  resetPassword: (token: string, password: string) =>
    call<void>("POST", "/v1/auth/reset-password", { token, password }),
  changePassword: (currentPassword: string, newPassword: string) =>
    call<void>("POST", "/v1/auth/change-password", { currentPassword, newPassword }),
  changeEmail: (newEmail: string, password: string) =>
    call<unknown>("POST", "/v1/auth/change-email", { newEmail, password }),
  confirmEmailChange: (token: string) =>
    call<void>("POST", "/v1/auth/confirm-email-change", { token }),
  sessions: () => call<{ items: SessionDto[] }>("GET", "/v1/auth/sessions"),
  revokeSession: (id: string) => call<void>("DELETE", `/v1/auth/sessions/${id}`),
  revokeOtherSessions: () => call<void>("POST", "/v1/auth/sessions/revoke-others"),

  me: () => call<{ user: MeDto }>("GET", "/v1/me"),
  updateProfile: (p: ProfilePatch) => call<{ user: MeDto }>("PATCH", "/v1/me/profile", p),
  updateUsername: (username: string) =>
    call<{ user: MeDto }>("PUT", "/v1/me/username", { username }),
  updatePreferences: (p: Partial<Preferences>) =>
    call<{ preferences: Preferences }>("PATCH", "/v1/me/preferences", p),
  completeOnboarding: () => call<{ user: MeDto }>("POST", "/v1/me/onboarding/complete"),
  uploadAvatar: (file: Blob) => {
    const f = new FormData();
    f.append("file", file, "photo");
    return call<{ user: MeDto }>("PUT", "/v1/me/avatar", f, 60_000);
  },
  removeAvatar: () => call<{ user: MeDto }>("DELETE", "/v1/me/avatar"),
  uploadVoiceIntro: (file: Blob) => {
    const f = new FormData();
    f.append("file", file, "intro");
    return call<{ user: MeDto }>("PUT", "/v1/me/voice-intro", f, 60_000);
  },
  importVoiceIntro: (savedId: string) =>
    call<{ user: MeDto }>("POST", "/v1/me/voice-intro/import", { savedId }),
  removeVoiceIntro: () => call<{ user: MeDto }>("DELETE", "/v1/me/voice-intro"),
  deleteAccount: (password: string) => call<void>("DELETE", "/v1/me", { password }),
  cancelDeletion: () => call<void>("POST", "/v1/me/cancel-deletion"),

  usernameAvailable: (u: string) =>
    call<{ available: boolean }>("GET", `/v1/usernames/${encodeURIComponent(u)}/available`),
  interests: () => call<{ items: InterestDto[] }>("GET", "/v1/interests"),
  discover: (query: Record<string, string | undefined>) => {
    const qs = new URLSearchParams(
      Object.entries(query).filter((e): e is [string, string] => Boolean(e[1])),
    ).toString();
    return call<Page<DiscoverCard>>("GET", `/v1/discover${qs ? `?${qs}` : ""}`);
  },
  availability: () => call<{ availability: AvailabilityDto }>("GET", "/v1/me/availability"),
  updateAvailability: (patch: Record<string, unknown>) =>
    call<{ availability: AvailabilityDto }>("PATCH", "/v1/me/availability", patch),
  invite: (body: { username: string; note?: string; topic?: string }) =>
    call<{ invitation: InvitationDto }>("POST", "/v1/invitations", body),
  invitations: (box: InvitationBox, cursor?: string) =>
    call<Page<InvitationDto>>(
      "GET",
      `/v1/invitations?box=${box}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
    ),
  invitationSummary: () => call<{ received: number }>("GET", "/v1/invitations/summary"),
  answerInvitation: (id: string, action: "accept" | "decline" | "cancel") =>
    call<void>("POST", `/v1/invitations/${encodeURIComponent(id)}/${action}`),
  profile: (username: string) =>
    call<{ profile: ProfileDto }>("GET", `/v1/users/${encodeURIComponent(username)}`),
  follow: (u: string) =>
    call<{ status: "following" | "requested" }>(
      "POST",
      `/v1/users/${encodeURIComponent(u)}/follow`,
    ),
  unfollow: (u: string) => call<void>("DELETE", `/v1/users/${encodeURIComponent(u)}/follow`),
  block: (u: string) => call<void>("POST", `/v1/users/${encodeURIComponent(u)}/block`),
  unblock: (u: string) => call<void>("DELETE", `/v1/users/${encodeURIComponent(u)}/block`),
  blocks: () => call<Page<PersonCard>>("GET", "/v1/me/blocks?limit=50"),
  followRequests: () => call<Page<PersonCard>>("GET", "/v1/me/follow-requests?limit=50"),
  answerRequest: (u: string, accept: boolean) =>
    call<void>(
      "POST",
      `/v1/me/follow-requests/${encodeURIComponent(u)}/${accept ? "accept" : "decline"}`,
    ),
};
