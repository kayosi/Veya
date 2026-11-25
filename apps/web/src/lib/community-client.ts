import type {
  CommunitiesPage,
  CommunityDto,
  CommunityMembersPage,
  CommunityRule,
  ModLogPage,
  NotificationsPage,
  PromptsDto,
  PushConfigDto,
} from "@veya/shared";
import { call } from "./identity-client";

const qs = (o: Record<string, string | number | undefined | null>) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o))
    if (v !== undefined && v !== null && v !== "") p.set(k, String(v));
  return p.toString();
};
const base = (slug: string) => `/v1/communities/${encodeURIComponent(slug)}`;
const who = (u: string) => encodeURIComponent(u);

export interface CommunityInput {
  slug: string;
  name: string;
  description: string;
  access: "public" | "private";
  kind: "community" | "space";
  topics: string[];
  rules: CommunityRule[];
}

export const communityApi = {
  list: (o: {
    scope: "mine" | "discover";
    q?: string;
    topic?: string;
    cursor?: string | null;
    limit?: number;
  }) =>
    call<CommunitiesPage>(
      "GET",
      `/v1/communities?${qs({ scope: o.scope, q: o.q, topic: o.topic, cursor: o.cursor, limit: o.limit })}`,
    ),
  create: (i: CommunityInput) => call<{ community: CommunityDto }>("POST", "/v1/communities", i),
  get: (slug: string) => call<{ community: CommunityDto }>("GET", base(slug)),
  update: (
    slug: string,
    p: Partial<Pick<CommunityInput, "name" | "description" | "access" | "topics" | "rules">>,
  ) => call<{ community: CommunityDto }>("PATCH", base(slug), p),
  join: (slug: string) => call<{ community: CommunityDto }>("POST", `${base(slug)}/join`),
  leave: (slug: string) => call<void>("POST", `${base(slug)}/leave`),
  settings: (slug: string, p: { notifyDiscussions: boolean }) =>
    call<{ community: CommunityDto }>("PATCH", `${base(slug)}/me`, p),
  members: (
    slug: string,
    view: "members" | "requests" | "invited" | "banned",
    cursor?: string | null,
  ) => call<CommunityMembersPage>("GET", `${base(slug)}/members?${qs({ view, cursor })}`),
  invite: (slug: string, username: string) =>
    call<void>("POST", `${base(slug)}/invitations`, { username }),
  approve: (slug: string, u: string) =>
    call<void>("POST", `${base(slug)}/requests/${who(u)}/approve`),
  deny: (slug: string, u: string) => call<void>("POST", `${base(slug)}/requests/${who(u)}/deny`),
  setRole: (slug: string, u: string, role: "moderator" | "member") =>
    call<void>("PUT", `${base(slug)}/members/${who(u)}/role`, { role }),
  transfer: (slug: string, username: string) =>
    call<void>("POST", `${base(slug)}/transfer`, { username }),
  removeMember: (slug: string, u: string) =>
    call<void>("DELETE", `${base(slug)}/members/${who(u)}`),
  ban: (slug: string, u: string, reason: string) =>
    call<void>("PUT", `${base(slug)}/bans/${who(u)}`, { reason }),
  unban: (slug: string, u: string) => call<void>("DELETE", `${base(slug)}/bans/${who(u)}`),
  removePost: (slug: string, postId: string, reason: string) =>
    call<void>("POST", `${base(slug)}/posts/${postId}/remove`, { reason }),
  log: (slug: string, cursor?: string | null) =>
    call<ModLogPage>("GET", `${base(slug)}/moderation-log?${qs({ cursor })}`),
};

export const notificationsApi = {
  list: (o: { unread?: boolean; cursor?: string | null } = {}) =>
    call<NotificationsPage>(
      "GET",
      `/v1/notifications?${qs({ unread: o.unread ? "true" : undefined, cursor: o.cursor, limit: 20 })}`,
    ),
  unread: () => call<{ unread: number }>("GET", "/v1/notifications/unread-count"),
  read: (id: string) => call<{ unread: number }>("POST", `/v1/notifications/${id}/read`),
  readAll: () => call<{ unread: number }>("POST", "/v1/notifications/read-all"),
};

export const pushApi = {
  config: () => call<PushConfigDto>("GET", "/v1/push/config"),
  subscribe: (sub: PushSubscriptionJSON) =>
    call<{ subscribed: boolean }>("POST", "/v1/push/subscriptions", sub),
  unsubscribe: (endpoint: string) => call<void>("DELETE", "/v1/push/subscriptions", { endpoint }),
};

export const promptsApi = { today: () => call<PromptsDto>("GET", "/v1/prompts/today") };
