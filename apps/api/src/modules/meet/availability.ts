import type { AvailabilityDto, PublicAvailability } from "@veya/shared";
import { sql } from "drizzle-orm";
import type { Database } from "../../db/client";
import { AppError } from "../../lib/errors";

export interface AvailabilityPatch {
  shared?: boolean;
  openToMeeting?: boolean;
  openToGroups?: boolean;
  topics?: string[];
  availableNowMinutes?: 30 | 60 | 120 | 240 | null;
  preferredLanguages?: string[];
  preferSameCountry?: boolean;
}

type Row = {
  shared: boolean;
  open_to_meeting: boolean;
  open_to_groups: boolean;
  topics: string[];
  available_until: Date | null;
  preferred_languages: string[];
  prefer_same_country: boolean;
};

/** What a person has chosen. Defaults: nothing shared, nothing on. */
export async function getAvailability(db: Database, userId: string): Promise<AvailabilityDto> {
  const res = await db.execute<Row>(
    sql`select shared, open_to_meeting, open_to_groups, topics, available_until, preferred_languages, prefer_same_country
        from user_availability where user_id = ${userId}`,
  );
  const r = res.rows[0];
  const live = r?.available_until && new Date(r.available_until).getTime() > Date.now();
  return {
    shared: r?.shared ?? false,
    openToMeeting: r?.open_to_meeting ?? false,
    openToGroups: r?.open_to_groups ?? false,
    topics: r?.topics ?? [],
    availableUntil: live && r?.available_until ? new Date(r.available_until).toISOString() : null,
    preferredLanguages: r?.preferred_languages ?? [],
    preferSameCountry: r?.prefer_same_country ?? false,
  };
}

const pgText = (items: string[]) =>
  items.length
    ? sql`array[${sql.join(
        items.map((i) => sql`${i}`),
        sql`, `,
      )}]::text[]`
    : sql`'{}'::text[]`;

export { pgText };

export async function setAvailability(
  db: Database,
  userId: string,
  patch: AvailabilityPatch,
): Promise<AvailabilityDto> {
  const current = await getAvailability(db, userId);
  const next = {
    shared: patch.shared ?? current.shared,
    openToMeeting: patch.openToMeeting ?? current.openToMeeting,
    openToGroups: patch.openToGroups ?? current.openToGroups,
    topics: patch.topics ? [...new Set(patch.topics)] : current.topics,
    preferredLanguages: patch.preferredLanguages
      ? [...new Set(patch.preferredLanguages)]
      : current.preferredLanguages,
    preferSameCountry: patch.preferSameCountry ?? current.preferSameCountry,
  };

  if (patch.topics?.length) {
    const found = await db.execute<{ slug: string }>(
      sql`select slug from interests where slug = any(${pgText(next.topics)})`,
    );
    if (found.rows.length !== next.topics.length)
      throw new AppError("VALIDATION_ERROR", "The request is invalid.", [
        { path: "topics", message: "Choose topics from the list." },
      ]);
  }

  let until: Date | null = current.availableUntil ? new Date(current.availableUntil) : null;
  if (patch.availableNowMinutes !== undefined) {
    if (patch.availableNowMinutes !== null && !next.shared)
      throw new AppError("VALIDATION_ERROR", "The request is invalid.", [
        {
          path: "availableNowMinutes",
          message: "Turn on sharing before you say you're available.",
        },
      ]);
    until =
      patch.availableNowMinutes === null
        ? null
        : new Date(Date.now() + patch.availableNowMinutes * 60_000);
  }
  // Withdrawing consent switches the live signal off immediately.
  if (!next.shared) until = null;

  await db.execute(sql`
    insert into user_availability
      (user_id, shared, open_to_meeting, open_to_groups, topics, available_until, preferred_languages, prefer_same_country)
    values (${userId}, ${next.shared}, ${next.openToMeeting}, ${next.openToGroups}, ${pgText(next.topics)},
            ${until}, ${pgText(next.preferredLanguages)}, ${next.preferSameCountry})
    on conflict (user_id) do update set
      shared = excluded.shared, open_to_meeting = excluded.open_to_meeting,
      open_to_groups = excluded.open_to_groups, topics = excluded.topics,
      available_until = excluded.available_until, preferred_languages = excluded.preferred_languages,
      prefer_same_country = excluded.prefer_same_country, updated_at = now()`);
  return getAvailability(db, userId);
}

/** The only shape other people ever see. Returns null unless the person chose to share. */
export async function publicAvailability(
  db: Database,
  userId: string,
): Promise<PublicAvailability | null> {
  const a = await getAvailability(db, userId);
  if (!a.shared) return null;
  return {
    openToMeeting: a.openToMeeting,
    openToGroups: a.openToGroups,
    topics: a.topics,
    availableNow: a.availableUntil !== null,
  };
}
