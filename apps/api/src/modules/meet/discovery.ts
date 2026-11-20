import type { DiscoverCard, DiscoverQuery, Page, Reason, VoiceIntroDto } from "@veya/shared";
import { sql } from "drizzle-orm";
import type { Database } from "../../db/client";
import { AppError } from "../../lib/errors";
import {
  type ContactPolicy,
  contactAllowed,
  NO_RELATION,
  type Relation,
} from "../users/visibility";
import { pgText } from "./availability";

/**
 * EXPLAINABLE RECOMMENDATIONS. No model, no randomness, no engagement signals: a fixed points table over
 * facts the person chose to share. The same inputs always give the same order, and every point is
 * reported back as a "reason" shown on the card.
 */
export const SCORE = {
  sharedInterest: 3, // per shared interest, up to 5
  sharedInterestCap: 5,
  sharedLanguage: 4, // per shared language, up to 2
  sharedLanguageCap: 2,
  mutualConnection: 2, // per mutual, up to 5
  mutualCap: 5,
  topicMatch: 3, // their stated topic is one of my interests, up to 2
  topicMatchCap: 2,
  availableNow: 3,
  openToMeeting: 2,
  sameCountry: 1,
  sameCountryPreferred: 3,
  newMember: 1,
} as const;
export const NEW_MEMBER_DAYS = 14;

export interface ViewerContext {
  interests: string[];
  /** Languages used for matching: preferred ones if the person set them, otherwise their profile languages. */
  languages: string[];
  /** Only set when the viewer chose to show their country. */
  country: string | null;
  preferSameCountry: boolean;
  onboardingCompleted: boolean;
}

export async function viewerContext(db: Database, userId: string): Promise<ViewerContext> {
  const res = await db.execute<{
    interests: string[];
    langs: string[];
    primary_language: string | null;
    preferred: string[] | null;
    country_code: string | null;
    location_sharing: string;
    prefer_same_country: boolean | null;
    onboarded: boolean;
  }>(sql`
    select
      coalesce((select array_agg(i.slug) from user_interests ui join interests i on i.id = ui.interest_id where ui.user_id = p.user_id), '{}') as interests,
      coalesce((select array_agg(language_code) from user_languages where user_id = p.user_id), '{}') as langs,
      p.primary_language, p.country_code, pr.location_sharing,
      a.preferred_languages as preferred, a.prefer_same_country,
      p.onboarding_completed_at is not null as onboarded
    from profiles p
    join user_preferences pr on pr.user_id = p.user_id
    left join user_availability a on a.user_id = p.user_id
    where p.user_id = ${userId}`);
  const r = res.rows[0];
  if (!r) throw new AppError("NOT_FOUND", "Account not found.");
  const own = [...new Set([...(r.primary_language ? [r.primary_language] : []), ...r.langs])];
  return {
    interests: r.interests,
    languages: r.preferred?.length ? r.preferred : own,
    country: r.location_sharing === "country" ? r.country_code : null,
    preferSameCountry: Boolean(r.prefer_same_country),
    onboardingCompleted: r.onboarded,
  };
}

/**
 * Pure statement of who may appear in someone's discovery. The SQL below implements exactly this and a
 * test compares the two over every combination, so the rule cannot drift.
 */
export interface EligibilityFacts {
  accountActive: boolean;
  onboardingCompleted: boolean;
  discoveryVisible: boolean;
  profileVisibility: "public" | "members" | "followers";
  isSelf: boolean;
  viewerFollowsActive: boolean;
  viewerFollowsAny: boolean;
  blockedEitherWay: boolean;
  includeFollowing: boolean;
}
export function eligibleForDiscovery(f: EligibilityFacts): boolean {
  if (f.isSelf || f.blockedEitherWay) return false;
  if (!f.accountActive || !f.onboardingCompleted || !f.discoveryVisible) return false;
  // Cards show bio and interests, so followers-only profiles appear only to approved followers.
  if (f.profileVisibility === "followers" && !f.viewerFollowsActive) return false;
  if (f.viewerFollowsAny && !f.includeFollowing) return false;
  return true;
}

/** Points for one candidate, from the facts the SQL measured. Mirrors the SQL expression (tested). */
export function scoreOf(f: {
  sharedInterests: number;
  sharedLanguages: number;
  mutuals: number;
  topicMatches: number;
  availableNow: boolean;
  openToMeeting: boolean;
  sameCountry: boolean;
  preferSameCountry: boolean;
  isNew: boolean;
}): number {
  return (
    Math.min(SCORE.sharedInterestCap, f.sharedInterests) * SCORE.sharedInterest +
    Math.min(SCORE.sharedLanguageCap, f.sharedLanguages) * SCORE.sharedLanguage +
    Math.min(SCORE.mutualCap, f.mutuals) * SCORE.mutualConnection +
    Math.min(SCORE.topicMatchCap, f.topicMatches) * SCORE.topicMatch +
    (f.availableNow ? SCORE.availableNow : 0) +
    (f.openToMeeting ? SCORE.openToMeeting : 0) +
    (f.sameCountry ? (f.preferSameCountry ? SCORE.sameCountryPreferred : SCORE.sameCountry) : 0) +
    (f.isNew ? SCORE.newMember : 0)
  );
}

type Row = {
  user_id: string;
  handle: string;
  display_name: string;
  avatar_key: string | null;
  bio: string | null;
  primary_language: string | null;
  langs: string[];
  c_interests: string[];
  shared_interests: string[];
  shared_langs: string[];
  mutuals: number;
  topic_matches: string[];
  country_code: string | null;
  location_sharing: string;
  same_country: boolean;
  a_shared: boolean | null;
  open_to_meeting: boolean | null;
  open_to_groups: boolean | null;
  a_topics: string[] | null;
  available_now: boolean;
  is_new: boolean;
  voice_intro_key: string | null;
  voice_intro_kind: string | null;
  voice_intro_seconds: number | null;
  who_can_invite: string;
  target_follows_viewer: string | null;
  viewer_follows: string | null;
  inv_id: string | null;
  inv_sender: string | null;
  score: number;
};

const encodeCursor = (score: number, id: string) =>
  Buffer.from(JSON.stringify({ s: score, id })).toString("base64url");
function decodeCursor(c: string | undefined): { s: number; id: string } | null {
  if (!c) return null;
  try {
    const v = JSON.parse(Buffer.from(c, "base64url").toString("utf8")) as {
      s: unknown;
      id: unknown;
    };
    if (
      typeof v.s !== "number" ||
      !Number.isInteger(v.s) ||
      typeof v.id !== "string" ||
      !/^[0-9a-f-]{36}$/.test(v.id)
    )
      throw new Error();
    return { s: v.s, id: v.id };
  } catch {
    throw new AppError("VALIDATION_ERROR", "The request is invalid.", [
      { path: "cursor", message: "Invalid cursor." },
    ]);
  }
}

export function reasonsFor(r: {
  sharedInterests: string[];
  sharedLanguages: string[];
  mutuals: number;
  topicMatches: string[];
  availableNow: boolean;
  openToMeeting: boolean;
  openToGroups: boolean;
  sameCountry: boolean;
  isNew: boolean;
}): Reason[] {
  const out: Reason[] = [];
  if (r.availableNow) out.push({ code: "available_now" });
  if (r.sharedInterests.length) out.push({ code: "shared_interests", items: r.sharedInterests });
  if (r.topicMatches.length) out.push({ code: "topic_match", items: r.topicMatches });
  if (r.sharedLanguages.length) out.push({ code: "shared_languages", items: r.sharedLanguages });
  if (r.mutuals > 0) out.push({ code: "mutual_connections", count: r.mutuals });
  if (r.openToMeeting) out.push({ code: "open_to_meeting" });
  if (r.openToGroups) out.push({ code: "open_to_groups" });
  if (r.sameCountry) out.push({ code: "same_country" });
  if (r.isNew) out.push({ code: "new_member" });
  return out;
}

export async function discover(
  db: Database,
  viewerId: string,
  q: DiscoverQuery,
  helpers: {
    avatarUrl: (u: string, k: string | null) => string | null;
    voiceUrl: (u: string, k: string | null) => string | null;
  },
): Promise<Page<DiscoverCard>> {
  const me = await viewerContext(db, viewerId);
  if (!me.onboardingCompleted)
    throw new AppError("FORBIDDEN", "Finish setting up your profile to meet people.");

  const limit = q.limit ?? 20;
  const cur = decodeCursor(q.cursor);
  const wantLangs = q.language ?? [];
  const wantInterests = q.interest ?? [];
  const f = (v: unknown) => v === "true";
  const myInterests = pgText(me.interests);
  const myLangs = pgText(me.languages);

  const filters = [
    wantLangs.length ? sql`c.langs && ${pgText(wantLangs)}` : null,
    wantInterests.length ? sql`c.c_interests && ${pgText(wantInterests)}` : null,
    q.topic ? sql`c.a_shared is true and ${q.topic} = any(c.a_topics)` : null,
    q.country
      ? sql`c.location_sharing = 'country' and c.country_code = ${q.country.toUpperCase()}`
      : null,
    f(q.availableNow) ? sql`c.available_now` : null,
    f(q.openToGroups) ? sql`c.a_shared is true and c.open_to_groups is true` : null,
  ].filter((x): x is NonNullable<typeof x> => x !== null);

  const viewerCountry = me.country ? sql`${me.country}` : sql`null::text`;
  const res = await db.execute<Row>(sql`
    select * from (
      select c.*,
        (
          least(${SCORE.sharedInterestCap}, cardinality(c.shared_interests)) * ${SCORE.sharedInterest}
          + least(${SCORE.sharedLanguageCap}, cardinality(c.shared_langs)) * ${SCORE.sharedLanguage}
          + least(${SCORE.mutualCap}, c.mutuals) * ${SCORE.mutualConnection}
          + least(${SCORE.topicMatchCap}, cardinality(c.topic_matches)) * ${SCORE.topicMatch}
          + case when c.available_now then ${SCORE.availableNow} else 0 end
          + case when c.open_to_meeting is true then ${SCORE.openToMeeting} else 0 end
          + case when c.same_country then ${me.preferSameCountry ? SCORE.sameCountryPreferred : SCORE.sameCountry} else 0 end
          + case when c.is_new then ${SCORE.newMember} else 0 end
        )::int as score
      from (
        select
          p.user_id, p.handle, p.display_name, p.avatar_key, p.bio, p.primary_language,
          p.country_code, pr.location_sharing, pr.who_can_invite,
          p.voice_intro_key, p.voice_intro_kind, p.voice_intro_seconds,
          a.shared as a_shared, a.open_to_meeting, a.open_to_groups, a.topics as a_topics,
          (a.shared is true and a.available_until > now()) as available_now,
          (p.created_at > now() - make_interval(days => ${NEW_MEMBER_DAYS})) as is_new,
          cl.langs, ci.c_interests,
          array(select x from unnest(ci.c_interests) x where x = any(${myInterests})) as shared_interests,
          array(select x from unnest(cl.langs) x where x = any(${myLangs})) as shared_langs,
          case when a.shared is true
            then array(select x from unnest(a.topics) x where x = any(${myInterests}))
            else '{}'::text[] end as topic_matches,
          (pr.location_sharing = 'country' and p.country_code is not null and p.country_code = ${viewerCountry}) as same_country,
          (select count(*)::int from follows f1
             join follows f2 on f2.follower_id = f1.followee_id and f2.followee_id = p.user_id and f2.status = 'active'
             join user_preferences mp on mp.user_id = f1.followee_id and mp.profile_visibility in ('public', 'members')
             join users mu on mu.id = f1.followee_id and mu.status = 'active'
           where f1.follower_id = ${viewerId} and f1.status = 'active'
             and not exists (select 1 from blocks bm where (bm.blocker_id = ${viewerId} and bm.blocked_id = f1.followee_id)
                                                        or (bm.blocker_id = f1.followee_id and bm.blocked_id = ${viewerId}))
          ) as mutuals,
          (select status from follows where follower_id = p.user_id and followee_id = ${viewerId}) as target_follows_viewer,
          vf.status as viewer_follows,
          inv.id as inv_id, inv.sender_id as inv_sender
        from profiles p
        join users u on u.id = p.user_id
        join user_preferences pr on pr.user_id = p.user_id
        left join user_availability a on a.user_id = p.user_id and a.shared
        left join follows vf on vf.follower_id = ${viewerId} and vf.followee_id = p.user_id
        left join lateral (
          select i.id, i.sender_id from invitations i
          where i.status = 'pending' and i.expires_at > now()
            and ((i.sender_id = ${viewerId} and i.recipient_id = p.user_id) or (i.sender_id = p.user_id and i.recipient_id = ${viewerId}))
          limit 1) inv on true
        cross join lateral (
          select coalesce(array_agg(i.slug order by i.slug), '{}'::text[]) as c_interests
          from user_interests ui join interests i on i.id = ui.interest_id where ui.user_id = p.user_id) ci
        cross join lateral (
          select array(select distinct x from unnest(
                   coalesce(array[p.primary_language], '{}'::text[]) || coalesce((select array_agg(language_code) from user_languages where user_id = p.user_id), '{}'::text[])
                 ) x where x is not null) as langs) cl
        where u.status = 'active'
          and p.onboarding_completed_at is not null
          and pr.discovery_visibility = 'everyone'
          and p.user_id <> ${viewerId}
          and (pr.profile_visibility in ('public', 'members') or vf.status = 'active')
          and not exists (select 1 from blocks b
                          where (b.blocker_id = ${viewerId} and b.blocked_id = p.user_id)
                             or (b.blocker_id = p.user_id and b.blocked_id = ${viewerId}))
          ${f(q.includeFollowing) ? sql`` : sql`and vf.follower_id is null`}
      ) c
      ${filters.length ? sql`where ${sql.join(filters, sql` and `)}` : sql``}
    ) s
    ${cur ? sql`where (s.score, s.user_id) < (${cur.s}::int, ${cur.id}::uuid)` : sql``}
    order by s.score desc, s.user_id desc
    limit ${limit + 1}`);

  const rows = res.rows.slice(0, limit);
  const last = rows[rows.length - 1];
  const items: DiscoverCard[] = rows.map((r) => {
    const langs = r.primary_language
      ? [r.primary_language, ...r.langs.filter((l) => l !== r.primary_language)]
      : r.langs;
    const rel: Relation = {
      ...NO_RELATION,
      viewerFollows: (r.viewer_follows as Relation["viewerFollows"]) ?? null,
      targetFollows: (r.target_follows_viewer as Relation["targetFollows"]) ?? null,
    };
    const shared = r.a_shared === true;
    const voice: VoiceIntroDto | null =
      r.voice_intro_key && r.voice_intro_kind && r.voice_intro_seconds !== null
        ? {
            url: helpers.voiceUrl(r.handle, r.voice_intro_key) as string,
            seconds: r.voice_intro_seconds,
            kind: r.voice_intro_kind as "natural" | "musical",
          }
        : null;
    return {
      username: r.handle,
      displayName: r.display_name,
      avatarUrl: helpers.avatarUrl(r.handle, r.avatar_key),
      bio: r.bio,
      languages: langs,
      interests: r.c_interests,
      sharedInterests: r.shared_interests,
      sharedLanguages: r.shared_langs,
      countryCode: r.location_sharing === "country" ? r.country_code : null,
      voiceIntro: voice,
      availability: shared
        ? {
            openToMeeting: Boolean(r.open_to_meeting),
            openToGroups: Boolean(r.open_to_groups),
            topics: r.a_topics ?? [],
            availableNow: r.available_now,
          }
        : null,
      reasons: reasonsFor({
        sharedInterests: r.shared_interests,
        sharedLanguages: r.shared_langs,
        mutuals: r.mutuals,
        topicMatches: r.topic_matches,
        availableNow: r.available_now,
        openToMeeting: Boolean(r.open_to_meeting),
        openToGroups: Boolean(r.open_to_groups),
        sameCountry: r.same_country,
        isNew: r.is_new,
      }),
      following: r.viewer_follows === "active",
      requested: r.viewer_follows === "pending",
      canInvite: contactAllowed(r.who_can_invite as ContactPolicy, rel),
      invitation: r.inv_id
        ? {
            id: r.inv_id,
            direction: r.inv_sender === viewerId ? "sent" : "received",
            status: "pending",
          }
        : null,
    };
  });
  return {
    items,
    nextCursor: res.rows.length > limit && last ? encodeCursor(last.score, last.user_id) : null,
  };
}
