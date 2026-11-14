import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { profiles, users } from "../src/db/schema";
import { createTestContext, TEST_DATABASE_URL } from "./helpers";

// Skipped (loudly) when no test database is configured. See README → "Running tests".
describe.skipIf(!TEST_DATABASE_URL)("database (integration)", () => {
  let ctx: Awaited<ReturnType<typeof createTestContext>>;

  beforeAll(async () => {
    ctx = await createTestContext();
  });
  afterAll(async () => ctx.close());

  async function makeUser() {
    const [u] = await ctx.db.insert(users).values({}).returning();
    if (!u) throw new Error("insert failed");
    return u;
  }

  it("applies migrations and /ready reports the database as up", async () => {
    const res = await ctx.app.inject({ method: "GET", url: "/ready" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: "ready", checks: { database: "up" } });
  });

  it("generates uuid ids and UTC timestamps by default", async () => {
    const u = await makeUser();
    expect(u.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(u.status).toBe("active");
    expect(u.createdAt).toBeInstanceOf(Date);
    expect(u.deletedAt).toBeNull();
  });

  it("rejects an unknown user status", async () => {
    await expect(
      ctx.db.execute(sql`insert into users (status) values ('banana')`),
    ).rejects.toThrow();
  });

  it("enforces case-insensitive unique handles", async () => {
    const a = await makeUser();
    const b = await makeUser();
    await ctx.db.insert(profiles).values({ userId: a.id, handle: "ada_l", displayName: "Ada" });
    await expect(
      ctx.db.execute(
        sql`insert into profiles (user_id, handle, display_name) values (${b.id}, 'ADA_L', 'Other')`,
      ),
    ).rejects.toThrow();
  });

  it("enforces handle format, length limits and country code format", async () => {
    const u = await makeUser();
    const bad = [
      sql`insert into profiles (user_id, handle, display_name) values (${u.id}, 'Bad Handle', 'X')`,
      sql`insert into profiles (user_id, handle, display_name) values (${u.id}, 'okhandle', '')`,
      sql`insert into profiles (user_id, handle, display_name, country_code) values (${u.id}, 'okhandle', 'X', 'ken')`,
      sql`insert into profiles (user_id, handle, display_name, bio) values (${u.id}, 'okhandle', 'X', ${"x".repeat(281)})`,
    ];
    for (const q of bad) await expect(ctx.db.execute(q)).rejects.toThrow();
  });

  it("cascades profile deletion with its user", async () => {
    const u = await makeUser();
    await ctx.db.insert(profiles).values({ userId: u.id, handle: "casc_user", displayName: "C" });
    await ctx.db.execute(sql`delete from users where id = ${u.id}`);
    const left = await ctx.db.execute(sql`select 1 from profiles where user_id = ${u.id}`);
    expect(left.rows).toHaveLength(0);
  });

  it("is idempotent: running migrations twice is safe", async () => {
    const { runMigrations } = await import("../src/db/migrate");
    await expect(runMigrations(TEST_DATABASE_URL as string)).resolves.toBeUndefined();
  });

  it("refuses to run against a non-test database name", async () => {
    const { assertSafeTestDatabase } = await import("./helpers");
    expect(() => assertSafeTestDatabase("postgres://u:p@h:5432/veya")).toThrow(/Refusing/);
    expect(() => assertSafeTestDatabase("postgres://u:p@h:5432/veya_test")).not.toThrow();
  });
});
