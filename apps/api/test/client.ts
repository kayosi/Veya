import type { FastifyInstance, InjectOptions } from "fastify";
import { expect } from "vitest";
import type { createTestContext } from "./helpers";

export type Ctx = Awaited<ReturnType<typeof createTestContext>>;
export const ORIGIN = "http://localhost:3000";
export const GOOD_PASSWORD = "violet-lantern-orbit-42";

/** Behaves like a browser: keeps cookies, sends the Origin header on every request. */
export class Client {
  cookie: string | undefined;
  constructor(
    readonly app: FastifyInstance,
    readonly origin: string | null = ORIGIN,
  ) {}

  async req(
    method: InjectOptions["method"],
    url: string,
    opts: {
      body?: unknown;
      headers?: Record<string, string>;
      payload?: Buffer;
      contentType?: string;
    } = {},
  ) {
    const headers: Record<string, string> = { ...(opts.headers ?? {}) };
    if (this.origin) headers.origin = this.origin;
    if (this.cookie) headers.cookie = this.cookie;
    if (opts.contentType) headers["content-type"] = opts.contentType;
    const res = await this.app.inject({
      method,
      url,
      headers,
      payload: opts.payload ?? (opts.body as object | undefined),
    });
    const set = res.headers["set-cookie"];
    const line = (Array.isArray(set) ? set : set ? [set] : []).find((c) =>
      c.startsWith("veya_session="),
    );
    if (line) {
      const value = line.split(";")[0] as string;
      this.cookie = value === "veya_session=" ? undefined : value;
    }
    return res;
  }
  get = (url: string) => this.req("GET", url);
  post = (url: string, body?: unknown) => this.req("POST", url, { body });
  patch = (url: string, body?: unknown) => this.req("PATCH", url, { body });
  put = (url: string, body?: unknown) => this.req("PUT", url, { body });
  del = (url: string, body?: unknown) =>
    this.req("DELETE", url, body === undefined ? {} : { body });

  /** multipart/form-data with one file field. */
  upload(
    method: "PUT" | "POST",
    url: string,
    data: Buffer,
    filename = "file.bin",
    mime = "application/octet-stream",
  ) {
    const boundary = `----veya${Math.random().toString(16).slice(2)}`;
    const head = Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${mime}\r\n\r\n`,
    );
    const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
    return this.req(method, url, {
      payload: Buffer.concat([head, data, tail]),
      contentType: `multipart/form-data; boundary=${boundary}`,
    });
  }
}

let counter = 0;
export const uniq = () => `${Date.now().toString(36)}${(counter++).toString(36)}`;

export interface Person {
  client: Client;
  email: string;
  username: string;
  userId: string;
}

/** Registers, verifies the email from the outbox and signs in. Optionally completes onboarding. */
export async function makePerson(
  ctx: Ctx,
  opts: {
    username?: string;
    email?: string;
    verify?: boolean;
    onboard?: boolean;
    prefs?: Record<string, unknown>;
  } = {},
): Promise<Person> {
  const id = uniq();
  const username = opts.username ?? `user_${id}`;
  const email = opts.email ?? `${username}@example.com`;
  const client = new Client(ctx.app);
  const reg = await client.post("/v1/auth/register", {
    email,
    password: GOOD_PASSWORD,
    username,
    displayName: `Person ${id}`,
    ageConfirmed: true,
    acceptTerms: true,
  });
  expect(reg.statusCode, reg.body).toBe(202);
  if (opts.verify !== false) await verifyFromOutbox(ctx, client, email);
  const login = await client.post("/v1/auth/login", { email, password: GOOD_PASSWORD });
  expect(login.statusCode, login.body).toBe(200);
  const userId = login.json().user.id as string;
  if (opts.onboard !== false && opts.verify !== false) {
    expect(
      (await client.patch("/v1/me/profile", { primaryLanguage: "en", languages: ["en"] }))
        .statusCode,
    ).toBe(200);
    expect((await client.post("/v1/me/onboarding/complete")).statusCode).toBe(200);
  }
  if (opts.prefs)
    expect((await client.patch("/v1/me/preferences", opts.prefs)).statusCode).toBe(200);
  return { client, email, username, userId };
}

export const tokenFrom = (text: string): string => {
  const m = /token=([A-Za-z0-9_%-]+)/.exec(text);
  if (!m?.[1]) throw new Error(`no token in: ${text}`);
  return decodeURIComponent(m[1]);
};

export async function verifyFromOutbox(ctx: Ctx, client: Client, email: string) {
  const mail = ctx.mailer.last(email);
  expect(mail?.subject).toMatch(/confirm your veya email/i);
  const res = await client.post("/v1/auth/verify-email", { token: tokenFrom(mail?.text ?? "") });
  expect(res.statusCode, res.body).toBe(204);
}
