import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { DiscoverCard } from "@veya/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AvailabilityPanel } from "./AvailabilityPanel";
import { activeFilterCount, NO_FILTERS, toQuery } from "./Filters";
import { PersonCardView } from "./PersonCardView";
import { reasonText } from "./reasons";

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
afterEach(() => vi.unstubAllGlobals());

const label = (s: string) => ({ music: "Music", football: "Football" })[s] ?? s;
const card = (over: Partial<DiscoverCard> = {}): DiscoverCard => ({
  username: "amina_k",
  displayName: "Amina Kamau",
  avatarUrl: null,
  bio: "Radio host. Loves long walks.",
  languages: ["sw", "en"],
  interests: ["music", "football"],
  sharedInterests: ["music"],
  sharedLanguages: ["en"],
  countryCode: null,
  voiceIntro: null,
  availability: null,
  reasons: [
    { code: "shared_interests", items: ["music"] },
    { code: "shared_languages", items: ["en"] },
  ],
  following: false,
  requested: false,
  canInvite: true,
  invitation: null,
  ...over,
});

describe("reasonText", () => {
  it("turns every reason into a plain sentence", () => {
    expect(reasonText({ code: "shared_interests", items: ["music", "football"] }, label)).toBe(
      "You both like Music, Football",
    );
    expect(reasonText({ code: "mutual_connections", count: 1 }, label)).toBe("1 mutual connection");
    expect(reasonText({ code: "mutual_connections", count: 3 }, label)).toBe(
      "3 mutual connections",
    );
    expect(reasonText({ code: "available_now" }, label)).toMatch(/now/i);
    expect(reasonText({ code: "shared_languages", items: ["sw"] }, label)).toContain("Kiswahili");
  });
});

describe("filters", () => {
  it("builds a compact query and counts active filters", () => {
    expect(toQuery(NO_FILTERS)).toEqual({
      language: undefined,
      interest: undefined,
      topic: undefined,
      availableNow: undefined,
      openToGroups: undefined,
      includeFollowing: undefined,
    });
    const f = { ...NO_FILTERS, language: "sw", interests: ["music", "art"], availableNow: true };
    expect(toQuery(f)).toMatchObject({
      language: "sw",
      interest: "music,art",
      availableNow: "true",
    });
    expect(activeFilterCount(f)).toBe(4);
  });
});

describe("PersonCardView", () => {
  it("shows why the person is suggested, with their profile link", () => {
    render(<PersonCardView card={card()} label={label} onChange={() => undefined} />);
    expect(screen.getByRole("link", { name: "Amina Kamau" })).toHaveAttribute("href", "/u/amina_k");
    expect(screen.getByText("You both like Music")).toBeInTheDocument();
    expect(screen.getByText("You both speak English")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Say hello" })).toBeInTheDocument();
  });

  it("sends an invitation with a note and then offers to cancel it", async () => {
    const f = vi.fn().mockResolvedValue(json(201, { invitation: { id: "inv-1" } }));
    vi.stubGlobal("fetch", f);
    const onChange = vi.fn();
    render(<PersonCardView card={card()} label={label} onChange={onChange} />);
    await userEvent.click(screen.getByRole("button", { name: "Say hello" }));
    await userEvent.type(screen.getByLabelText(/say hello to amina/i), "Fellow music fan!");
    await userEvent.click(screen.getByRole("button", { name: /send invitation/i }));
    await waitFor(() => expect(onChange).toHaveBeenCalled());
    const [, init] = f.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toEqual({
      username: "amina_k",
      note: "Fellow music fan!",
    });
    expect(onChange.mock.calls[0]?.[0].invitation).toMatchObject({
      id: "inv-1",
      direction: "sent",
    });
  });

  it("explains a refusal instead of failing silently", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        json(429, {
          error: {
            code: "RATE_LIMITED",
            message: "You've sent a lot of invitations today. Try again tomorrow.",
          },
        }),
      ),
    );
    render(<PersonCardView card={card()} label={label} onChange={() => undefined} />);
    await userEvent.click(screen.getByRole("button", { name: "Say hello" }));
    await userEvent.click(screen.getByRole("button", { name: /send invitation/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/try again tomorrow/i);
  });

  it("offers accept / not now for a received invitation", () => {
    render(
      <PersonCardView
        card={card({ invitation: { id: "i", direction: "received", status: "pending" } })}
        label={label}
        onChange={() => undefined}
      />,
    );
    expect(screen.getByRole("button", { name: /accept invitation/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /not now/i })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Say hello" })).not.toBeInTheDocument();
  });

  it("does not offer an invitation to someone who isn't taking them", () => {
    render(
      <PersonCardView card={card({ canInvite: false })} label={label} onChange={() => undefined} />,
    );
    expect(screen.queryByRole("button", { name: "Say hello" })).not.toBeInTheDocument();
    expect(screen.getByText(/isn't taking invitations/i)).toBeInTheDocument();
  });
});

describe("AvailabilityPanel", () => {
  const catalog = [{ slug: "music", label: "Music" }];
  const base = {
    shared: false,
    openToMeeting: false,
    openToGroups: false,
    topics: [],
    availableUntil: null,
    preferredLanguages: [],
    preferSameCountry: false,
  };

  it("is off by default and reveals options only after consent", async () => {
    const f = vi
      .fn()
      .mockImplementation(async (_u: string, init: RequestInit) =>
        init.method === "PATCH"
          ? json(200, { availability: { ...base, shared: true } })
          : json(200, { availability: base }),
      );
    vi.stubGlobal("fetch", f);
    render(<AvailabilityPanel catalog={catalog as never} />);
    const consent = await screen.findByLabelText(/share my availability/i);
    expect(consent).not.toBeChecked();
    expect(screen.queryByLabelText(/open to meeting new people/i)).not.toBeInTheDocument();
    expect(screen.getByText(/off by default/i)).toBeInTheDocument();
    await userEvent.click(consent);
    expect(await screen.findByLabelText(/open to meeting new people/i)).toBeInTheDocument();
    const patch = f.mock.calls.find(([, i]) => (i as RequestInit).method === "PATCH");
    expect(JSON.parse(((patch as unknown[])[1] as RequestInit).body as string)).toEqual({
      shared: true,
    });
  });
});
