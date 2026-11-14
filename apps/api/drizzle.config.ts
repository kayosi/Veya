import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/db/schema/index.ts",
  out: "./migrations",
  // Only needed for `drizzle-kit` commands that talk to the DB (push/studio); `generate` does not.
  dbCredentials: { url: process.env.DATABASE_URL ?? "postgres://localhost:5432/veya" },
  strict: true,
  verbose: true,
});
