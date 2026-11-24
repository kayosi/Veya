import { loadEnv } from "../config/env";
import { createDatabase } from "../db/client";
import { createAnalyticsService } from "../modules/discover/analytics";

// `pnpm --filter @veya/api metrics [days]` — aggregate counts only, no identities.
const days = Math.min(365, Math.max(1, Number(process.argv[2]) || 7));
const { db, pool } = createDatabase(loadEnv().DATABASE_URL);
createAnalyticsService(db)
  .metrics(days)
  .then((m) => console.log(JSON.stringify(m, null, 2)))
  .catch((e: unknown) => {
    console.error("Metrics failed:", e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
