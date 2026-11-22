import type {
  CallDto,
  ConversationDetail,
  ConversationSummary,
  IceServersDto,
  MessageDto,
  ReportReason,
} from "@veya/shared";
import { call } from "./identity-client";

export const newClientId = (): string => crypto.randomUUID();

export const talkApi = {
  list: (box: "active" | "archived" = "active", cursor?: string) =>
    call<{ conversations: ConversationSummary[]; nextCursor: string | null }>(
      "GET",
      `/v1/conversations?box=${box}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
    ),
  start: (username: string) =>
    call<{ conversation: ConversationDetail }>("POST", "/v1/conversations", { username }),
  detail: (id: string) =>
    call<{ conversation: ConversationDetail }>("GET", `/v1/conversations/${id}`),
  messages: (id: string, q: { before?: number; after?: number } = {}) => {
    const qs = new URLSearchParams({ limit: "30" });
    if (q.before) qs.set("before", String(q.before));
    if (q.after !== undefined) qs.set("after", String(q.after));
    return call<{ messages: MessageDto[]; hasMore: boolean }>(
      "GET",
      `/v1/conversations/${id}/messages?${qs}`,
    );
  },
  sendText: (id: string, body: string, clientId: string) =>
    call<{ message: MessageDto }>("POST", `/v1/conversations/${id}/messages`, { body, clientId }),
  sendVoice: (id: string, blob: Blob, clientId: string) => {
    const form = new FormData();
    form.append("file", blob, "voice-message");
    return call<{ message: MessageDto }>(
      "POST",
      `/v1/conversations/${id}/voice?clientId=${clientId}`,
      form,
      60_000,
    );
  },
  sendSaved: (id: string, savedId: string, clientId: string) =>
    call<{ message: MessageDto }>(
      "POST",
      `/v1/conversations/${id}/voice-import`,
      { savedId, clientId },
      30_000,
    ),
  markRead: (id: string) => call<void>("POST", `/v1/conversations/${id}/read`, {}),
  settings: (id: string, p: { muted?: boolean; archived?: boolean }) =>
    call<void>("PATCH", `/v1/conversations/${id}`, p),
  clear: (id: string) => call<void>("POST", `/v1/conversations/${id}/clear`),
  leave: (id: string) => call<void>("POST", `/v1/conversations/${id}/leave`),
  deleteMessage: (id: string, scope: "me" | "everyone") =>
    call<void>("DELETE", `/v1/messages/${id}?scope=${scope}`),

  createGroup: (title: string, usernames: string[]) =>
    call<{ conversation: ConversationDetail }>("POST", "/v1/groups", { title, usernames }),
  renameGroup: (id: string, title: string) => call<void>("PATCH", `/v1/groups/${id}`, { title }),
  addMember: (id: string, username: string) =>
    call<void>("POST", `/v1/groups/${id}/members`, { username }),
  removeMember: (id: string, username: string) =>
    call<void>("DELETE", `/v1/groups/${id}/members/${username}`),
  setRole: (id: string, username: string, role: "admin" | "member") =>
    call<void>("PATCH", `/v1/groups/${id}/members/${username}`, { role }),
  respond: (id: string, accept: boolean) =>
    call<void>("POST", `/v1/groups/${id}/${accept ? "accept" : "decline"}`),

  report: (p: {
    target: "user" | "message" | "conversation" | "post";
    id: string;
    reason: ReportReason;
    details?: string;
    block?: boolean;
  }) => call<{ id: string }>("POST", "/v1/reports", p),
  block: (username: string) => call<void>("POST", `/v1/users/${username}/block`),

  startCall: (conversationId: string) =>
    call<{ call: CallDto }>("POST", "/v1/calls", { conversationId }),
  acceptCall: (id: string) => call<{ call: CallDto }>("POST", `/v1/calls/${id}/accept`),
  declineCall: (id: string) => call<{ call: CallDto }>("POST", `/v1/calls/${id}/decline`),
  cancelCall: (id: string) => call<{ call: CallDto }>("POST", `/v1/calls/${id}/cancel`),
  endCall: (id: string) => call<{ call: CallDto }>("POST", `/v1/calls/${id}/end`),
  activeCall: () => call<{ call: CallDto | null }>("GET", "/v1/calls/active"),
  calls: (cursor?: string) =>
    call<{ calls: CallDto[]; nextCursor: string | null }>(
      "GET",
      `/v1/calls${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`,
    ),
  iceServers: () => call<IceServersDto>("GET", "/v1/calls/ice-servers"),
};
