import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { reasonText } from "@/lib/discover-client";
import { PostBody } from "./PostBody";

vi.mock("next/link", () => ({
  default: ({ href, children, ...r }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...r}>
      {children}
    </a>
  ),
}));
afterEach(cleanup);

describe("PostBody", () => {
  it("links hashtags to their topic page and leaves the rest as text", () => {
    render(<PostBody text="Learning #Español today, 100% #2026 <b>x</b>" />);
    const link = screen.getByRole("link", { name: "#Español" });
    expect(link.getAttribute("href")).toBe(`/t/${encodeURIComponent("español")}`);
    expect(screen.queryByRole("link", { name: "#2026" })).toBeNull();
    expect(screen.getByText(/<b>x<\/b>/)).toBeTruthy();
  });
});

describe("reasonText", () => {
  it("explains signals in plain words", () => {
    expect(reasonText({ code: "topic", items: ["jazz"] })).toContain("#jazz");
    expect(reasonText({ code: "new_voice" })).toMatch(/new voice/i);
    expect(reasonText({ code: "friends_follow", count: 1 })).toMatch(/someone you follow/);
    expect(reasonText({ code: "friends_follow", count: 3 })).toMatch(/3 people/);
  });
});
