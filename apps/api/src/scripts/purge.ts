import { loadEnv } from "../config/env";
import { createDatabase } from "../db/client";
import { createLogger } from "../lib/logger";
import { LocalStorage } from "../lib/storage";
import { purgeAccounts } from "../modules/auth/purge";
import { maintainInvitations } from "../modules/meet/pair";
import { maintainTalk } from "../modules/talk/maintenance";

// `pnpm --filter @veya/api purge` — schedule daily (cron / platform scheduler).
const env = loadEnv();
const { db, pool } = createDatabase(env.DATABASE_URL);
const log = createLogger(env) as never;
purgeAccounts({ db, env, storage: new LocalStorage(env.STORAGE_DIR), log })
  .then(async (r) => {
    console.log(`Deleted ${r.accountsDeleted} account(s) past the grace period.`);
    const m = await maintainInvitations(db);
    console.log(`Invitations: ${m.expired} expired, ${m.deleted} old record(s) removed.`);
    const t = await maintainTalk({ db, storage: new LocalStorage(env.STORAGE_DIR) });
    console.log(
      `Talk: ${t.conversationsRemoved} unreachable conversation(s) removed, ${t.evidenceDeleted} evidence file(s) and ${t.reportsDeleted} old report(s) deleted.`,
    );
  })
  .catch((e: unknown) => {
    console.error("Purge failed:", e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
