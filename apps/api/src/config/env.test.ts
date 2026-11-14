import { describe, expect, it } from "vitest";
import { EnvError, loadEnv } from "./env";

const base = { DATABASE_URL: "postgres://u:p@localhost:5432/veya" };

describe("loadEnv", () => {
  it("applies defaults", () => {
    const env = loadEnv(base);
    expect(env.API_PORT).toBe(4000);
    expect(env.NODE_ENV).toBe("development");
    expect(env.TRUST_PROXY).toBe(false);
    expect(env.WEB_ORIGIN).toEqual(["http://localhost:3000"]);
  });

  it("parses comma-separated origins and booleans", () => {
    const env = loadEnv({
      ...base,
      WEB_ORIGIN: "https://veya.app, https://www.veya.app",
      TRUST_PROXY: "true",
    });
    expect(env.WEB_ORIGIN).toEqual(["https://veya.app", "https://www.veya.app"]);
    expect(env.TRUST_PROXY).toBe(true);
  });

  it("fails fast listing every problem without echoing values", () => {
    const secret = "mysql://user:hunter2@host/db";
    let message = "";
    try {
      loadEnv({ DATABASE_URL: secret, API_PORT: "99999", WEB_ORIGIN: "not a url" });
    } catch (e) {
      expect(e).toBeInstanceOf(EnvError);
      message = (e as Error).message;
    }
    expect(message).toContain("DATABASE_URL");
    expect(message).toContain("API_PORT");
    expect(message).toContain("WEB_ORIGIN");
    expect(message).not.toContain("hunter2");
  });

  it("requires DATABASE_URL", () => {
    expect(() => loadEnv({})).toThrow(EnvError);
  });
});
