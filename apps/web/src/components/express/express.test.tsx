import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { PostDto } from "@veya/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { checkVideoFile, clock, expressApi, uploadVideo } from "@/lib/express-client";
import { PostCard } from "./PostCard";

vi.mock("next/link", () => ({
  default: ({ href, children, ...r }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...r}>
      {children}
    </a>
  ),
}));
vi.mock("../talk/ReportDialog", () => ({
  ReportDialog: ({ target, id }: { target: string; id: string }) => (
    <div>
      report {target} {id}
    </div>
  ),
}));

const base: PostDto = {
  id: "p1",
  kind: "text",
  author: { username: "ada", displayName: "Ada Lovelace", avatarUrl: null },
  mine: false,
  body: "hello world",
  audience: null,
  community: null,
  status: "published",
  failure: null,
  voice: null,
  video: null,
  image: null,
  parentId: null,
  replyCount: 0,
  createdAt: new Date(2026, 10, 20, 10).toISOString(),
  publishedAt: new Date(2026, 10, 20, 10).toISOString(),
  editedAt: null,
  canReply: true,
  replyPolicy: "everyone",
  challenge: false,
  reactions: { like: 0, love: 0, laugh: 0, moved: 0 },
  myReaction: null,
  reposts: 0,
  iReposted: false,
  repostedBy: null,
  authorFollowing: "following",
  styleShared: false,
};
const noop = () => undefined;
const card = (o: Partial<PostDto>, extra: Partial<Parameters<typeof PostCard>[0]> = {}) =>
  render(
    <PostCard post={{ ...base, ...o }} onChange={noop} onDeleted={noop} signedIn {...extra} />,
  );

afterEach(() => vi.restoreAllMocks());

describe("helpers", () => {
  it("formats clock time", () => {
    expect(clock(5)).toBe("0:05");
    expect(clock(125)).toBe("2:05");
  });
  it("checks a video file before uploading", () => {
    expect(checkVideoFile({ size: 1000, type: "video/mp4", name: "a.mp4" })).toBeNull();
    expect(checkVideoFile({ size: 1000, type: "", name: "clip.MOV" })).toBeNull();
    expect(checkVideoFile({ size: 61 * 1024 * 1024, type: "video/mp4", name: "a.mp4" })).toMatch(
      /60 MB/,
    );
    expect(checkVideoFile({ size: 10, type: "application/pdf", name: "a.pdf" })).toMatch(
      /MP4, MOV or WebM/,
    );
  });
});

describe("video upload", () => {
  class FakeXhr {
    static last: FakeXhr;
    upload: {
      onprogress?: (e: { lengthComputable: boolean; loaded: number; total: number }) => void;
    } = {};
    onload?: () => void;
    onerror?: () => void;
    onabort?: () => void;
    ontimeout?: () => void;
    status = 0;
    responseText = "";
    withCredentials = false;
    timeout = 0;
    url = "";
    sent: FormData | null = null;
    constructor() {
      FakeXhr.last = this;
    }
    open(_m: string, url: string) {
      this.url = url;
    }
    setRequestHeader() {}
    send(f: FormData) {
      this.sent = f;
    }
    abort() {
      this.onabort?.();
    }
  }
  const file = new File([new Uint8Array(10)], "clip.mp4", { type: "video/mp4" });

  it("reports progress, sends credentials and the client id, and resolves with the post", async () => {
    vi.stubGlobal("XMLHttpRequest", FakeXhr);
    const seen: number[] = [];
    const h = uploadVideo(file, { audience: "public", caption: "hi", clientId: "cid-1" }, (f) =>
      seen.push(f),
    );
    const x = FakeXhr.last;
    expect(x.url).toContain("/v1/posts/video?");
    expect(x.url).toContain("clientId=cid-1");
    expect(x.withCredentials).toBe(true);
    x.upload.onprogress?.({ lengthComputable: true, loaded: 5, total: 10 });
    x.status = 202;
    x.responseText = JSON.stringify({ post: { ...base, id: "v1", status: "processing" } });
    x.onload?.();
    await expect(h.promise).resolves.toMatchObject({ id: "v1", status: "processing" });
    expect(seen).toEqual([0.5, 1]);
  });
  it("turns server and network failures into messages a person can act on", async () => {
    vi.stubGlobal("XMLHttpRequest", FakeXhr);
    const a = uploadVideo(file, { audience: "public", caption: "", clientId: "c" }, noop);
    FakeXhr.last.status = 400;
    FakeXhr.last.responseText = JSON.stringify({
      error: { code: "VALIDATION_ERROR", message: "Keep videos under 60 seconds." },
    });
    FakeXhr.last.onload?.();
    await expect(a.promise).rejects.toMatchObject({
      message: "Keep videos under 60 seconds.",
      status: 400,
    });
    const b = uploadVideo(file, { audience: "public", caption: "", clientId: "c" }, noop);
    FakeXhr.last.onerror?.();
    await expect(b.promise).rejects.toMatchObject({ kind: "network" });
    const c = uploadVideo(file, { audience: "public", caption: "", clientId: "c" }, noop);
    c.abort();
    await expect(c.promise).rejects.toThrow(/cancelled/i);
  });
});

describe("PostCard", () => {
  it("labels natural and musical voice differently and shows the length", () => {
    const { unmount } = card({
      kind: "voice",
      voice: { url: "/v1/posts/p1/audio", seconds: 65, kind: "natural" },
    });
    expect(screen.getByText("Natural voice")).toBeTruthy();
    expect(screen.getByText("1:05")).toBeTruthy();
    unmount();
    card({ kind: "voice", voice: { url: "/v1/posts/p1/audio", seconds: 9, kind: "musical" } });
    expect(screen.getByText("Musical voice")).toBeTruthy();
  });
  it("shows a video with its poster and an honest processing state only the author sees", () => {
    const { container, unmount } = card({
      kind: "video",
      video: {
        url: "/v1/posts/p1/video",
        thumbUrl: "/v1/posts/p1/thumb",
        seconds: 12,
        width: 1280,
        height: 720,
      },
    });
    expect(container.querySelector("video")?.getAttribute("poster")).toContain(
      "/v1/posts/p1/thumb",
    );
    unmount();
    card({ kind: "video", mine: true, status: "processing", body: null });
    expect(screen.getByRole("status").textContent).toMatch(/Processing your video/);
  });
  it("explains a failed video and never leaves a dead end", () => {
    card({
      kind: "video",
      mine: true,
      status: "failed",
      failure: "We couldn't process that video.",
      body: null,
    });
    expect(screen.getByRole("alert").textContent).toMatch(
      /couldn't process that video.*upload it again/i,
    );
    expect(screen.getByRole("button", { name: "Delete" })).toBeTruthy();
  });
  it("offers edit and delete to the author, report to everyone else", () => {
    const { unmount } = card({ mine: true, audience: "public" });
    expect(screen.getByRole("button", { name: "Edit" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Delete" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Report" })).toBeNull();
    unmount();
    card({});
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
    expect(screen.getByRole("button", { name: "Report" })).toBeTruthy();
  });
  it("hides the audience from other people and lets a thread owner delete replies", () => {
    const { unmount } = card({ audience: null });
    expect(screen.queryByText("Everyone")).toBeNull();
    unmount();
    card({ parentId: "root" }, { threadOwner: true, inThread: true });
    expect(screen.getByRole("button", { name: "Delete" })).toBeTruthy();
  });
  it("asks before deleting, then deletes", async () => {
    const del = vi.spyOn(expressApi, "remove").mockResolvedValue(undefined);
    const onDeleted = vi.fn();
    card({ mine: true, audience: "public" }, { onDeleted });
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(screen.getByRole("alertdialog").textContent).toMatch(/can't be undone/);
    expect(del).not.toHaveBeenCalled();
    fireEvent.click(screen.getAllByRole("button", { name: "Delete" })[0] as HTMLElement);
    await waitFor(() => expect(onDeleted).toHaveBeenCalledWith("p1"));
    expect(del).toHaveBeenCalledWith("p1");
  });
  it("keeps the post and shows the reason when saving an edit fails", async () => {
    vi.spyOn(expressApi, "update").mockRejectedValue(new Error("boom"));
    card({ mine: true, audience: "public" });
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "changed" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/didn't work/));
  });
  it("opens the report form for a post", () => {
    card({});
    fireEvent.click(screen.getByRole("button", { name: "Report" }));
    expect(screen.getByText("report post p1")).toBeTruthy();
  });
  it("links to the thread with a reply count", () => {
    card({ replyCount: 3 });
    expect(screen.getByRole("link", { name: "3 replies" }).getAttribute("href")).toBe("/p/p1");
  });
});

describe("engagement", () => {
  const fresh = (o: Partial<PostDto> = {}) => ({ ...base, ...o });
  it("reacts once, replaces on another kind, and toggles off on the same one", async () => {
    const react = vi.spyOn(expressApi, "react").mockResolvedValue({ post: base });
    const unreact = vi.spyOn(expressApi, "unreact").mockResolvedValue(undefined);
    vi.spyOn(expressApi, "get")
      .mockResolvedValueOnce({ post: fresh({ myReaction: "love" }) })
      .mockResolvedValue({ post: fresh() });
    card({});
    fireEvent.click(screen.getByRole("button", { name: /^Love/ }));
    await waitFor(() => expect(react).toHaveBeenCalledWith("p1", "love"));
    expect(unreact).not.toHaveBeenCalled();
    cleanup();
    card({ myReaction: "love", reactions: { like: 0, love: 1, laugh: 0, moved: 0 } });
    const on = screen.getByRole("button", { name: /^Love/ });
    expect(on.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(on);
    await waitFor(() => expect(unreact).toHaveBeenCalledWith("p1"));
  });
  it("cannot react to or share your own post", () => {
    card({ mine: true, audience: "public" });
    expect((screen.getByRole("button", { name: /^Like/ }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect(screen.queryByRole("button", { name: /^Share/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Continue privately" })).toBeNull();
  });
  it("does not offer sharing on a reply", () => {
    card({ parentId: "root" });
    expect(screen.queryByRole("button", { name: /^Share/ })).toBeNull();
  });
  it("shows who shared a post and marks challenges", () => {
    card({
      challenge: true,
      repostedBy: { username: "bo", displayName: "Bo", avatarUrl: null },
    });
    expect(screen.getByText("Challenge")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Bo" }).getAttribute("href")).toBe("/u/bo");
    expect(screen.getByRole("link", { name: "Respond to the challenge" })).toBeTruthy();
  });
  it("invites privately with a note and explains that they decide", async () => {
    const go = vi
      .spyOn(expressApi, "continuePrivately")
      .mockResolvedValue({ result: { kind: "invitation", invitationId: "i1", status: "pending" } });
    card({});
    fireEvent.click(screen.getByRole("button", { name: "Continue privately" }));
    expect(screen.getByText(/They decide whether to accept/)).toBeTruthy();
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Loved this" } });
    fireEvent.click(screen.getByRole("button", { name: "Send invitation" }));
    await waitFor(() => expect(go).toHaveBeenCalledWith("p1", "Loved this"));
    await waitFor(() => expect(screen.getByRole("status").textContent).toMatch(/Invitation sent/));
  });
  it("shows the server's reason when the person can't be invited", async () => {
    const { IdentityError } = await import("@/lib/identity-client");
    vi.spyOn(expressApi, "continuePrivately").mockRejectedValue(
      new IdentityError("api", "They aren't taking invitations right now.", { status: 403 }),
    );
    card({});
    fireEvent.click(screen.getByRole("button", { name: "Continue privately" }));
    fireEvent.click(screen.getByRole("button", { name: "Send invitation" }));
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toMatch(/aren't taking invitations/),
    );
  });
  it("offers a shared musical style only when the author shared it", () => {
    card({
      kind: "voice",
      voice: { kind: "musical", seconds: 5, url: "/a" },
      styleShared: true,
    } as Partial<PostDto>);
    expect(screen.getByRole("link", { name: "Use this style" }).getAttribute("href")).toContain(
      "/voice?style=p1",
    );
    cleanup();
    card({ kind: "voice", voice: { kind: "musical", seconds: 5, url: "/a" } } as Partial<PostDto>);
    expect(screen.queryByRole("link", { name: "Use this style" })).toBeNull();
  });
  it("shows no engagement controls to signed-out visitors", () => {
    card({}, { signedIn: false });
    expect(screen.queryByRole("group", { name: "Reactions" })).toBeNull();
  });
});
