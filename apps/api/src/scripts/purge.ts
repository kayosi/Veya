import { sql } from "drizzle-orm";
import { loadEnv } from "../config/env";
import { createDatabase } from "../db/client";
import { createLogger } from "../lib/logger";
import { createStorage, type ObjectStorage } from "../lib/storage";
import { purgeAccounts } from "../modules/auth/purge";
import { maintainExpress } from "../modules/express/maintenance";
import { maintainInvitations } from "../modules/meet/pair";
import { createSafetyService } from "../modules/safety/service";
import { maintainTalk } from "../modules/talk/maintenance";

// `pnpm --filter @veya/api purge` — schedule daily (cron / platform scheduler).
const env = loadEnv();
const { db, pool } = createDatabase(env.DATABASE_URL);
const log = createLogger(env) as never;
createStorage(env)
  .then((storage) => run(storage))
  .catch((e: unknown) => {
    console.error("Purge failed:", e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => pool.end());

function run(storage: ObjectStorage) {
  return purgeAccounts({ db, env, storage, log }).then(async (r) => {
    console.log(`Deleted ${r.accountsDeleted} account(s) past the grace period.`);
    const m = await maintainInvitations(db);
    console.log(`Invitations: ${m.expired} expired, ${m.deleted} old record(s) removed.`);
    const t = await maintainTalk({ db, storage });
    console.log(
      `Talk: ${t.conversationsRemoved} unreachable conversation(s) removed, ${t.evidenceDeleted} evidence file(s) and ${t.reportsDeleted} old report(s) deleted.`,
    );
    const x = await maintainExpress({ db, storage });
    console.log(
      `Express: ${x.stuckRemoved} failed or stuck upload(s) and ${x.removedPurged} removed post(s) past the appeal period deleted.`,
    );
    const ended = await createSafetyService({ db, env, storage, log } as never).expireSuspensions();
    console.log(`Safety: ${ended} time-limited suspension(s) ended.`);
    const old = await db.execute(
      sql`delete from moderation_actions where created_at < now() - interval '2 years'`,
    );
    console.log(`Safety: ${old.rowCount ?? 0} moderation record(s) older than two years deleted.`);
  });
}
