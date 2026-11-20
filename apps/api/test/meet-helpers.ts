import { sql } from "drizzle-orm";
import type { Ctx, Person } from "./client";

/** Set a person's discovery-relevant profile in one call. */
export async function setupProfile(
  p: Person,
  o: {
    interests?: string[];
    languages?: string[];
    primary?: string;
    country?: string;
    bio?: string;
  } = {},
) {
  const res = await p.client.patch("/v1/me/profile", {
    primaryLanguage: o.primary ?? "en",
    languages: o.languages ?? [],
    interests: o.interests ?? [],
    ...(o.country ? { countryCode: o.country } : {}),
    ...(o.bio ? { bio: o.bio } : {}),
  });
  if (res.statusCode !== 200) throw new Error(res.body);
}

export const discoverNames = async (p: Person, qs = "") => {
  const res = await p.client.get(`/v1/discover${qs ? `?${qs}` : ""}`);
  if (res.statusCode !== 200) throw new Error(`${res.statusCode} ${res.body}`);
  return res.json() as {
    items: {
      username: string;
      reasons: { code: string; items?: string[]; count?: number }[];
      [k: string]: unknown;
    }[];
    nextCursor: string | null;
  };
};
export const names = (r: { items: { username: string }[] }) => r.items.map((i) => i.username);

/** Bulk-insert `n` finished, discoverable profiles directly (fast path for pagination and performance). */
export async function seedPeople(ctx: Ctx, n: number, prefix: string) {
  await ctx.db.execute(sql`
    with u as (insert into users (id) select gen_random_uuid() from generate_series(1, ${n}) returning id),
    numbered as (select id, row_number() over () as rn from u),
    p as (
      insert into profiles (user_id, handle, display_name, primary_language, bio, country_code, onboarding_completed_at)
      select id, ${prefix} || rn, 'Seed ' || rn, (array['en','sw','fr','es','pt'])[1 + (rn % 5)::int],
             'Hello from ' || rn, (array['KE','NG','BR','FR','ES'])[1 + (rn % 5)::int], now()
      from numbered returning user_id),
    pr as (insert into user_preferences (user_id, location_sharing)
           select user_id, case when random() < 0.5 then 'country' else 'off' end from p returning user_id),
    ui as (insert into user_interests (user_id, interest_id)
           select n.id, i.id from numbered n
           cross join lateral (select id from interests order by hashtext(n.id::text || id::text) limit 4) i returning 1),
    ul as (insert into user_languages (user_id, language_code)
           select id, (array['en','sw','fr','es','pt'])[1 + ((rn + 1) % 5)::int] from numbered returning 1)
    select 1`);
  const r = await ctx.db.execute<{ user_id: string; handle: string }>(
    sql`select user_id, handle from profiles where handle like ${`${prefix}%`} order by handle`,
  );
  return r.rows;
}
