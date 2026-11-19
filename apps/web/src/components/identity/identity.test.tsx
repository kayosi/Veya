import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthProvider } from "@/lib/auth";
import { RegisterForm } from "./AuthForms";
import { RequireAuth } from "./RequireAuth";

const push = vi.fn();
const replace = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, replace }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/",
}));

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

beforeEach(() => {
  push.mockClear();
  replace.mockClear();
});
afterEach(() => vi.unstubAllGlobals());

describe("RegisterForm", () => {
  it("blocks submission with clear per-field messages and does not call the API", async () => {
    const f = vi.fn().mockResolvedValue(json(200, { available: true }));
    vi.stubGlobal("fetch", f);
    render(<RegisterForm />);
    await userEvent.click(screen.getByRole("button", { name: /create account/i }));
    expect(
      (await screen.findAllByText(/./, { selector: "[id$='-error'], [role='alert']" })).length,
    ).toBeGreaterThan(0);
    expect(f.mock.calls.some(([u]) => String(u).endsWith("/v1/auth/register"))).toBe(false);
  });

  it("shows the same neutral 'check your inbox' screen on success", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockImplementation(async (u: string) =>
          String(u).includes("/available")
            ? json(200, { available: true })
            : json(202, { ok: true }),
        ),
    );
    render(<RegisterForm />);
    await userEvent.type(screen.getByLabelText(/email/i), "new@example.com");
    await userEvent.type(screen.getByLabelText(/^password/i), "a-long-enough-passphrase");
    await userEvent.type(screen.getByLabelText(/username/i), "newperson");
    await userEvent.type(screen.getByLabelText(/your name/i), "New Person");
    for (const box of screen.getAllByRole("checkbox")) await userEvent.click(box);
    await userEvent.click(screen.getByRole("button", { name: /create account/i }));
    await waitFor(() => expect(screen.getByText(/new@example.com/)).toBeInTheDocument());
  });
});

describe("RequireAuth", () => {
  it("sends signed-out visitors to sign in and renders nothing private", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(json(401, { error: { code: "UNAUTHENTICATED", message: "no" } })),
    );
    render(
      <AuthProvider>
        <RequireAuth>{() => <p>secret</p>}</RequireAuth>
      </AuthProvider>,
    );
    await waitFor(() =>
      expect(replace.mock.calls.length + push.mock.calls.length).toBeGreaterThan(0),
    );
    expect(screen.queryByText("secret")).not.toBeInTheDocument();
  });
});
