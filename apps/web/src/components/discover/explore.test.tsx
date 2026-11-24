import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { discoverApi } from "@/lib/discover-client";
import { Explore } from "./Explore";

let query = "";
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(query),
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock("next/link", () => ({
  default: ({ href, children, ...r }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...r}>
      {children}
    </a>
  ),
}));
vi.mock("@/lib/auth", () => ({ useAuth: () => ({ status: "signedOut", me: null }) }));
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Explore", () => {
  it("shows honest empty states when nothing is happening yet", async () => {
    query = "";
    vi.spyOn(discoverApi, "topics").mockResolvedValue({ trending: [], interests: [] });
    vi.spyOn(discoverApi, "creators").mockResolvedValue({ items: [] });
    render(<Explore />);
    await waitFor(() => expect(screen.getByText(/No topic has been used/)).toBeTruthy());
    expect(screen.getByText(/they will show up here/)).toBeTruthy();
  });

  it("shows an error with retry when loading fails", async () => {
    query = "";
    vi.spyOn(discoverApi, "topics").mockRejectedValue(new Error("x"));
    vi.spyOn(discoverApi, "creators").mockResolvedValue({ items: [] });
    render(<Explore />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy());
  });

  it("explains an empty search", async () => {
    query = "q=zzzz";
    vi.spyOn(discoverApi, "search").mockResolvedValue({
      people: [],
      tags: [],
      posts: [],
      hasMore: false,
    });
    render(<Explore />);
    await waitFor(() => expect(screen.getByText(/Nothing found for/)).toBeTruthy());
  });
});
