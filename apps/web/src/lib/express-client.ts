import type {
  Audience,
  ConnectionsPage,
  ContinueResult,
  FeedPage,
  PostDto,
  ReactionKind,
  ReactorsPage,
  RepliesPage,
  ReplyPolicy,
  VoiceStyle,
} from "@veya/shared";
import { API_URL } from "./api-client";
import { call, IdentityError } from "./identity-client";

export const newClientId = (): string => crypto.randomUUID();

const qs = (o: Record<string, string | undefined>) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== "") p.set(k, v);
  return p.toString();
};
const form = (blob: Blob, name: string) => {
  const f = new FormData();
  f.append("file", blob, name);
  return f;
};

export type FeedScope =
  | "latest"
  | "following"
  | "user"
  | "mine"
  | "active"
  | "challenges"
  | "community";

/** Extra choices a person makes when sharing. Booleans travel as strings in upload query strings. */
export interface ShareOptions {
  replyPolicy?: ReplyPolicy;
  challenge?: boolean;
  community?: string;
}
const opts = (o: ShareOptions) => ({
  ...(o.replyPolicy ? { replyPolicy: o.replyPolicy } : {}),
  ...(o.challenge ? { challenge: "true" } : {}),
  ...(o.community ? { community: o.community } : {}),
});

export const expressApi = {
  feed: (
    scope: FeedScope,
    o: {
      username?: string;
      cursor?: string | null;
      kind?: string;
      tag?: string;
      community?: string;
    } = {},
  ) =>
    call<FeedPage>(
      "GET",
      `/v1/posts?${qs({ scope, username: o.username, kind: o.kind === "all" ? undefined : o.kind, tag: o.tag, community: o.community, cursor: o.cursor ?? undefined, limit: "15" })}`,
    ),
  get: (id: string) => call<{ post: PostDto }>("GET", `/v1/posts/${id}`),
  replies: (id: string, cursor?: string | null) =>
    call<RepliesPage>(
      "GET",
      `/v1/posts/${id}/replies?${qs({ cursor: cursor ?? undefined, limit: "30" })}`,
    ),

  createText: (p: {
    body: string;
    audience: Audience;
    clientId: string;
    draft?: boolean;
    replyPolicy?: ReplyPolicy;
    challenge?: boolean;
    community?: string;
  }) => call<{ post: PostDto }>("POST", "/v1/posts", { draft: false, ...p }),
  update: (id: string, p: { body?: string; audience?: Audience; replyPolicy?: ReplyPolicy }) =>
    call<{ post: PostDto }>("PATCH", `/v1/posts/${id}`, p),
  publish: (id: string) => call<{ post: PostDto }>("POST", `/v1/posts/${id}/publish`, {}),
  remove: (id: string) => call<void>("DELETE", `/v1/posts/${id}`),
  setImage: (id: string, file: Blob) =>
    call<{ post: PostDto }>("POST", `/v1/posts/${id}/image`, form(file, "photo"), 60_000),
  removeImage: (id: string) => call<{ post: PostDto }>("DELETE", `/v1/posts/${id}/image`),

  voice: (
    blob: Blob,
    m: { audience: Audience; caption: string; clientId: string } & ShareOptions,
  ) =>
    call<{ post: PostDto }>(
      "POST",
      `/v1/posts/voice?${qs({ audience: m.audience, caption: m.caption, clientId: m.clientId, ...opts(m) })}`,
      form(blob, "voice-post"),
      90_000,
    ),
  voiceImport: (
    m: {
      savedId: string;
      audience: Audience;
      caption: string;
      clientId: string;
      shareStyle?: boolean;
    } & ShareOptions,
  ) => call<{ post: PostDto }>("POST", "/v1/posts/voice-import", m, 30_000),

  react: (id: string, kind: ReactionKind) =>
    call<{ post: PostDto }>("PUT", `/v1/posts/${id}/reaction`, { kind }),
  unreact: (id: string) => call<void>("DELETE", `/v1/posts/${id}/reaction`),
  reactors: (id: string, cursor?: string | null) =>
    call<ReactorsPage>("GET", `/v1/posts/${id}/reactions?${qs({ cursor: cursor ?? undefined })}`),
  repost: (id: string) => call<{ post: PostDto }>("PUT", `/v1/posts/${id}/repost`, {}),
  unrepost: (id: string) => call<void>("DELETE", `/v1/posts/${id}/repost`),
  style: (id: string) => call<{ style: VoiceStyle }>("GET", `/v1/posts/${id}/style`),
  continuePrivately: (id: string, note?: string) =>
    call<{ result: ContinueResult }>("POST", `/v1/posts/${id}/continue`, note ? { note } : {}),

  connections: (
    kind: "followers" | "following" | "shared",
    username: string,
    cursor?: string | null,
  ) =>
    call<ConnectionsPage>(
      "GET",
      `/v1/users/${encodeURIComponent(username)}/${kind}?${qs({ cursor: cursor ?? undefined, limit: "30" })}`,
    ),
  mutuals: (cursor?: string | null) =>
    call<ConnectionsPage>(
      "GET",
      `/v1/me/mutuals?${qs({ cursor: cursor ?? undefined, limit: "30" })}`,
    ),
  removeFollower: (username: string) =>
    call<void>("DELETE", `/v1/me/followers/${encodeURIComponent(username)}`),

  reply: (id: string, body: string, clientId: string) =>
    call<{ reply: PostDto }>("POST", `/v1/posts/${id}/replies`, { body, clientId }),
  replyVoice: (id: string, blob: Blob, clientId: string) =>
    call<{ reply: PostDto }>(
      "POST",
      `/v1/posts/${id}/replies/voice?clientId=${clientId}`,
      form(blob, "voice-reply"),
      60_000,
    ),
  replyImport: (id: string, savedId: string, clientId: string) =>
    call<{ reply: PostDto }>(
      "POST",
      `/v1/posts/${id}/replies/voice-import`,
      { savedId, clientId },
      30_000,
    ),
};

export interface UploadHandle {
  promise: Promise<PostDto>;
  abort: () => void;
}

/**
 * Video upload with real progress (fetch cannot report upload progress, XHR can). The File and clientId are
 * kept by the caller, so a failed attempt is retried by calling this again with the same arguments: the
 * server treats the same clientId as the same post. There is no resumable chunking (docs/express.md).
 */
export function uploadVideo(
  file: File,
  m: { audience: Audience; caption: string; clientId: string } & ShareOptions,
  onProgress: (fraction: number) => void,
): UploadHandle {
  const xhr = new XMLHttpRequest();
  const promise = new Promise<PostDto>((resolve, reject) => {
    xhr.open(
      "POST",
      `${API_URL}/v1/posts/video?${qs({ audience: m.audience, caption: m.caption, clientId: m.clientId, ...opts(m) })}`,
    );
    xhr.withCredentials = true;
    xhr.timeout = 10 * 60_000;
    xhr.setRequestHeader("accept", "application/json");
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(e.loaded / e.total);
    };
    xhr.onerror = () =>
      reject(
        new IdentityError(
          "network",
          "The upload was interrupted. Check your connection and try again.",
        ),
      );
    xhr.ontimeout = () =>
      reject(
        new IdentityError("timeout", "That took too long. Check your connection and try again."),
      );
    xhr.onabort = () => reject(new IdentityError("network", "Upload cancelled."));
    xhr.onload = () => {
      let json: { post?: PostDto; error?: { message?: string; code?: string } } | undefined;
      try {
        json = JSON.parse(xhr.responseText);
      } catch {
        json = undefined;
      }
      if (xhr.status >= 200 && xhr.status < 300 && json?.post) {
        onProgress(1);
        resolve(json.post);
      } else
        reject(
          new IdentityError("api", json?.error?.message ?? "We couldn't upload that video.", {
            status: xhr.status,
            ...(json?.error?.code ? { code: json.error.code } : {}),
          }),
        );
    };
    const f = new FormData();
    f.append("file", file, file.name);
    xhr.send(f);
  });
  return { promise, abort: () => xhr.abort() };
}

/** Friendly seconds → m:ss. */
export const clock = (s: number): string =>
  `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

export const REPLY_POLICY_LABEL: Record<ReplyPolicy, string> = {
  everyone: "Everyone",
  followers: "My followers",
  nobody: "Nobody",
};

export const AUDIENCE_LABEL: Record<Audience, string> = {
  public: "Everyone",
  followers: "Followers",
  private: "Only me",
};

/** Matches the API's limit so the UI can refuse early with a clear message. */
export function checkVideoFile(file: { size: number; type: string; name: string }): string | null {
  if (file.size > 60 * 1024 * 1024)
    return "That video is over 60 MB. Trim it or pick a shorter clip.";
  if (!/^video\/(mp4|quicktime|webm)$/.test(file.type) && !/\.(mp4|mov|m4v|webm)$/i.test(file.name))
    return "Use an MP4, MOV or WebM video.";
  return null;
}
