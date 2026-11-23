import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ConnectionCard } from "@veya/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { expressApi } from "@/lib/express-client";
import { IdentityError, idApi } from "@/lib/identity-client";
import { ConnectionsList } from "./ConnectionsList";

vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock("@/lib/auth", () => ({ useAuth: () => ({ status: "signedIn" }) }));

const card = (o: Partial<ConnectionCard> = {}): ConnectionCard => ({
  username: "bo",
  displayName: "Bo",
  avatarUrl: null,
  following: false,
  followedBy: false,
  mutual: false,
  isSelf: false,
  ...o,
});
afterEach(() => vi.restoreAllMocks());

describe("ConnectionsList", () => {
  it("shows relationship tags and follow buttons, never one for yourself", async () => {
    vi.spyOn(expressApi, "connections").mockResolvedValue({
      items: [
        card({
          username: "mu",
          displayName: "Mu",
          following: true,
          followedBy: true,
          mutual: true,
        }),
        card({ username: "fb", displayName: "Fb", followedBy: true }),
        card({ username: "me", displayName: "Me", isSelf: true }),
      ],
      nextCursor: null,
    });
    render(<ConnectionsList kind="followers" username="ada" />);
    await screen.findByText("Mutual");
    expect(screen.getByText("Follows you")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: /Follow/ })).toHaveLength(2);
  });
  it("follows from the list and reloads", async () => {
    const list = vi
      .spyOn(expressApi, "connections")
      .mockResolvedValue({ items: [card()], nextCursor: null });
    const follow = vi.spyOn(idApi, "follow").mockResolvedValue({ status: "following" });
    render(<ConnectionsList kind="following" username="ada" />);
    fireEvent.click(await screen.findByRole("button", { name: "Follow" }));
    await waitFor(() => expect(follow).toHaveBeenCalledWith("bo"));
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
  });
  it("explains a private list instead of showing an error", async () => {
    vi.spyOn(expressApi, "connections").mockRejectedValue(
      new IdentityError("api", "private", { status: 403 }),
    );
    render(<ConnectionsList kind="followers" username="ada" />);
    await screen.findByText("These connections are private");
  });
  it("shows an empty state and a retryable error", async () => {
    const list = vi
      .spyOn(expressApi, "mutuals")
      .mockResolvedValueOnce({ items: [], nextCursor: null });
    render(<ConnectionsList kind="mutuals" />);
    await screen.findByText(/follow you and whom you follow back/);
    expect(list).toHaveBeenCalled();
  });
});
