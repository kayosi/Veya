import { type SQL, sql } from "drizzle-orm";

/**
 * A Postgres array literal built from bound parameters. (Passing a JS array straight into a drizzle `sql`
 * template expands it into a parenthesised list, which is not an array.)
 */
export function pgArray(values: readonly string[], type: "uuid" | "text"): SQL {
  if (values.length === 0) return sql`'{}'::${sql.raw(type)}[]`;
  return sql`array[${sql.join(
    values.map((v) => sql`${v}`),
    sql`, `,
  )}]::${sql.raw(type)}[]`;
}
