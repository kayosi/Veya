import { sql } from "drizzle-orm";
import { loadEnv } from "../config/env";
import { createDatabase } from "../db/client";

// `pnpm --filter @veya/api staff <grant|revoke|list> [username] [moderator|admin]`
// Staff roles are only ever granted here, by someone with database access. There is no API for it.
const env = loadEnv();
const { db, pool } = createDatabase(env.DATABASE_URL);
const [cmd, username, role] = process.argv.slice(2);

async function run() {
  if (cmd === "list") {
    const r = await db.execute<{ handle: string; staff_role: string }>(
      sql`select p.handle, u.staff_role from users u join profiles p on p.user_id = u.id where u.staff_role is not null order by 2, 1`,
    );
    for (const x of r.rows) console.log(`${x.staff_role.padEnd(10)} @${x.handle}`);
    if (r.rows.length === 0) console.log("No staff accounts.");
    return;
  }
  if ((cmd !== "grant" && cmd !== "revoke") || !username) {
    console.error("Usage: staff <grant|revoke|list> [username] [moderator|admin]");
    process.exitCode = 1;
    return;
  }
  if (cmd === "grant" && role !== "moderator" && role !== "admin") {
    console.error("Say which role: moderator or admin.");
    process.exitCode = 1;
    return;
  }
  const value = cmd === "grant" ? role : null;
  const r = await db.execute(sql`
    update users set staff_role = ${value}, updated_at = now()
    where id = (select user_id from profiles where lower(handle) = lower(${username}))`);
  if ((r.rowCount ?? 0) === 0) {
    console.error(`No account with the username @${username}.`);
    process.exitCode = 1;
    return;
  }
  console.log(
    cmd === "grant" ? `@${username} is now ${role}.` : `@${username} is no longer staff.`,
  );
}
run()
  .catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
