import { sql } from "drizzle-orm";
import { buildApp } from "../src/app";
import { loadEnv } from "../src/config/env";
import { createDatabase } from "../src/db/client";
import { runMigrations } from "../src/db/migrate";
import { createLogger } from "../src/lib/logger";

export const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;

/** Guard: integration tests only ever run against a database whose name ends in `_test`. */
export function assertSafeTestDatabase(url: string): void {
  const name = new URL(url).pathname.replace(/^\//, "");
  if (!name.endsWith("_test")) {
    throw new Error(`Refusing to run destructive tests against "${name}" (name must end in _test)`);
  }
}

export async function createTestContext(overrides: Record<string, string> = {}) {
  if (!TEST_DATABASE_URL) throw new Error("TEST_DATABASE_URL is not set");
  assertSafeTestDatabase(TEST_DATABASE_URL);
  await runMigrations(TEST_DATABASE_URL);
  const env = loadEnv({
    NODE_ENV: "test",
    DATABASE_URL: TEST_DATABASE_URL,
    ...overrides,
  });
  const { db, pool } = createDatabase(TEST_DATABASE_URL);
  await db.execute(sql`truncate table users cascade`);
  const app = await buildApp({ env, logger: createLogger(env), db });
  return {
    app,
    db,
    pool,
    async close() {
      await app.close();
      await pool.end();
    },
  };
}
