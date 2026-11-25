import { loadEnv } from "../config/env";
import { createDatabase } from "../db/client";
import type { AppContext } from "../lib/context";
import { createLogger } from "../lib/logger";
import { sendReminders } from "../modules/notifications/reminders";
import { Hub } from "../modules/talk/hub";

// `pnpm --filter @veya/api reminders` — schedule daily. At most one gentle reminder per person per week,
// and only for people who turned reminders on (Settings → Notifications).
const env = loadEnv();
const { db, pool } = createDatabase(env.DATABASE_URL);
const ctx = {
  env,
  db,
  log: createLogger(env),
  hub: new Hub(),
  afterBlock: [],
} as unknown as AppContext;
sendReminders(ctx)
  .then((n) => console.log(`Sent ${n} reminder(s).`))
  .catch((e: unknown) => {
    console.error("Reminders failed:", e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
