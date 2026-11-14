import { buildApp } from "./app";
import { EnvError, loadEnv } from "./config/env";
import { createDatabase } from "./db/client";
import { createLogger } from "./lib/logger";

async function main() {
  const env = loadEnv();
  const logger = createLogger(env);
  const { db, pool } = createDatabase(env.DATABASE_URL);
  const app = await buildApp({ env, logger, db });

  const shutdown = async (signal: string) => {
    logger.info({ signal }, "shutting down");
    try {
      await app.close();
      await pool.end();
      process.exit(0);
    } catch (err) {
      logger.error({ err }, "error during shutdown");
      process.exit(1);
    }
  };
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));

  await app.listen({ host: env.API_HOST, port: env.API_PORT });
}

main().catch((err: unknown) => {
  if (err instanceof EnvError) {
    console.error(err.message);
  } else {
    console.error("Fatal startup error:", err);
  }
  process.exit(1);
});
