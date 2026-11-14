import { defineConfig } from "vitest/config";

// Load the repo-root .env (TEST_DATABASE_URL) when present. Real environment variables win.
try {
  process.loadEnvFile(new URL("../../.env", import.meta.url));
} catch {
  // No .env file: DB integration tests will be skipped.
}

export default defineConfig({
  test: {
    include: ["src/**/*.test.ts", "test/**/*.test.ts"],
    // DB integration tests share one database, so run files one at a time.
    fileParallelism: false,
    hookTimeout: 30_000,
  },
});
