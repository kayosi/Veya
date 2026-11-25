import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { CommunityDto, NotificationDto } from "@veya/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { communityApi, notificationsApi } from "@/lib/community-client";
import { describe as line } from "@/lib/notification-text";
import { PostBody } from "../express/PostBody";
import { NotificationBell } from "../notifications/NotificationBell";
import { NotificationCenter } from "../notifications/NotificationCenter";
import { CommunitiesPage } from "./CommunitiesPage";
import { CommunityView } from "./CommunityView";
import { CreateCommunity, slugify } from "./CreateCommunity";

const auth = vi.hoisted(() => ({
  value: {
    status: "signedIn",
    me: { emailVerified: true, username: "ada" },
    refresh: () => undefined,
  } as Record<string, unknown>,
}));
const unread = vi.hoisted(() => ({ value: 0 }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("next/link", () => ({
  default: ({ href, children, ...r }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...r}>
      {children}
    </a>
  ),
}));
vi.mock("@/lib/auth", () => ({ useAuth: () => auth.value }));
const stable = vi.hoisted(() => ({ refresh: () => undefined, set: () => undefined }));
vi.mock("@/lib/notifications", () => ({
  useNotifications: () => ({ unread: unread.value, ...stable }),
}));
vi.mock("../express/FeedPage", () => ({ PostList: () => <div>post list</div> }));

beforeEach(() => {
  auth.value = {
    status: "signedIn",
    me: { emailVerified: true, username: "ada" },
    refresh: () => undefined,
  };
  unread.value = 0;
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const n = (o: Partial<NotificationDto>): NotificationDto => ({
  id: "n1",
  kind: "follow",
  actor: { username: "bo", displayName: "Bo", avatarUrl: null } as NotificationDto["actor"],
  count: 1,
  postId: null,
  conversationId: null,
  community: null,
  data: {},
  read: false,
  at: new Date().toISOString(),
  ...o,
});

const community = (o: Partial<CommunityDto> = {}): CommunityDto => ({
  slug: "music",
  name: "Music",
  description: "About music",
  kind: "space",
  access: "public",
  topics: ["music"],
  memberCount: 3,
  maxMembers: 100,
  rules: [{ title: "Be kind", body: "" }],
  createdAt: new Date().toISOString(),
  me: { role: null, status: null, notifyDiscussions: false },
  canView: true,
  canPost: false,
  canModerate: false,
  ...o,
});

describe("notification lines", () => {
  it("describe the event without including any content", () => {
    expect(line(n({ kind: "follow" })).text).toBe("Bo started following you");
    expect(line(n({ kind: "follow" })).href).toBe("/u/bo");
    expect(line(n({ kind: "reaction", count: 3, postId: "p1" }))).toEqual({
      text: "Bo and 2 others reacted to your post",
      href: "/p/p1",
    });
    expect(line(n({ kind: "message", conversationId: "c1" })).href).toBe("/talk/c1");
    expect(
      line(n({ kind: "community_request", community: { slug: "music", name: "Music" } })).href,
    ).toBe("/c/music");
  });
});

describe("PostBody mentions", () => {
  it("links @handles and #tags but not emails", () => {
    render(<PostBody text="hi @grace and #music, mail ada@example.com" />);
    expect(screen.getByRole("link", { name: "@grace" }).getAttribute("href")).toBe("/u/grace");
    expect(screen.getByRole("link", { name: "#music" }).getAttribute("href")).toBe("/t/music");
    expect(screen.queryByRole("link", { name: "@example" })).toBeNull();
  });
});

describe("NotificationBell", () => {
  it("shows the unread count and caps it", () => {
    unread.value = 120;
    render(<NotificationBell />);
    expect(screen.getByRole("link", { name: "Notifications, 120 unread" })).toBeTruthy();
    expect(screen.getByText("99+")).toBeTruthy();
  });
  it("is hidden when signed out", () => {
    auth.value = { status: "signedOut", me: null, refresh: () => undefined };
    const { container } = render(<NotificationBell />);
    expect(container.innerHTML).toBe("");
  });
});

describe("NotificationCenter", () => {
  it("explains an empty list", async () => {
    vi.spyOn(notificationsApi, "list").mockResolvedValue({
      items: [],
      nextCursor: null,
      unread: 0,
    });
    render(<NotificationCenter />);
    await waitFor(() => expect(screen.getByText("Nothing yet")).toBeTruthy());
  });
  it("shows an error with retry", async () => {
    vi.spyOn(notificationsApi, "list").mockRejectedValue(new Error("x"));
    render(<NotificationCenter />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy());
  });
  it("marks everything as read", async () => {
    vi.spyOn(notificationsApi, "list").mockResolvedValue({
      items: [n({})],
      nextCursor: null,
      unread: 1,
    });
    const all = vi.spyOn(notificationsApi, "readAll").mockResolvedValue({ unread: 0 });
    render(<NotificationCenter />);
    await waitFor(() => expect(screen.getByText("Bo started following you")).toBeTruthy());
    await userEvent.click(screen.getByRole("button", { name: "Mark all as read" }));
    await waitFor(() => expect(all).toHaveBeenCalled());
    await waitFor(() =>
      expect(
        (screen.getByRole("button", { name: "Mark all as read" }) as HTMLButtonElement).disabled,
      ).toBe(true),
    );
  });
});

describe("communities", () => {
  it("lists nothing honestly", async () => {
    vi.spyOn(communityApi, "list").mockResolvedValue({ items: [], nextCursor: null });
    render(<CommunitiesPage />);
    await waitFor(() => expect(screen.getByText("You haven't joined any yet")).toBeTruthy());
  });
  it("prefills the form from a conversation-space starter without creating anything", async () => {
    const create = vi.spyOn(communityApi, "create");
    render(<CreateCommunity />);
    await userEvent.click(screen.getByRole("button", { name: "Language exchange" }));
    expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("Language exchange");
    expect((screen.getByLabelText("Web address") as HTMLInputElement).value).toBe(
      "language-exchange",
    );
    expect(create).not.toHaveBeenCalled();
    expect(slugify("Café & Co!")).toBe("cafe-co");
  });
  it("shows only a request prompt for a private community the viewer has not joined", async () => {
    vi.spyOn(communityApi, "get").mockResolvedValue({
      community: community({ access: "private", canView: false, rules: null }),
    });
    render(<CommunityView slug="music" />);
    await waitFor(() => expect(screen.getByText("This community is private")).toBeTruthy());
    expect(screen.getByRole("button", { name: "Ask to join" })).toBeTruthy();
    expect(screen.queryByText("post list")).toBeNull();
  });
  it("offers moderation only to moderators", async () => {
    const get = vi.spyOn(communityApi, "get");
    get.mockResolvedValue({
      community: community({
        me: { role: "member", status: "active", notifyDiscussions: false },
        canPost: true,
      }),
    });
    const { unmount } = render(<CommunityView slug="music" />);
    await waitFor(() => expect(screen.getByRole("tab", { name: "Discussions" })).toBeTruthy());
    expect(screen.queryByRole("tab", { name: "Moderation" })).toBeNull();
    unmount();
    get.mockResolvedValue({
      community: community({
        me: { role: "moderator", status: "active", notifyDiscussions: false },
        canPost: true,
        canModerate: true,
      }),
    });
    render(<CommunityView slug="music" />);
    await waitFor(() => expect(screen.getByRole("tab", { name: "Moderation" })).toBeTruthy());
    expect(within(screen.getByRole("tablist")).getAllByRole("tab")).toHaveLength(4);
  });
  it("says so when the community does not exist", async () => {
    const { IdentityError } = await import("@/lib/identity-client");
    vi.spyOn(communityApi, "get").mockRejectedValue(
      new IdentityError("api", "nope", { status: 404 }),
    );
    render(<CommunityView slug="nope" />);
    await waitFor(() => expect(screen.getByText("We couldn't find that community")).toBeTruthy());
  });
});
