"use client";

import type { InterestDto, ProfileDto } from "@veya/shared";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { useAuth } from "@/lib/auth";
import { IdentityError, idApi, mediaSrc } from "@/lib/identity-client";
import { countryName, languageName, OPEN_TO_LABELS } from "@/lib/reference-data";
import { safetyApi } from "@/lib/safety-client";
import { tracker } from "@/lib/tracker";
import { Avatar } from "../Avatar";
import { Button, ButtonLink } from "../Button";
import { Chip } from "../Chip";
import { PostList } from "../express/FeedPage";
import { InviteSheet } from "../meet/InviteSheet";
import { StatePanel } from "../StatePanel";
import styles from "./identity.module.css";

type Load =
  | { kind: "loading" }
  | { kind: "notFound" }
  | { kind: "error" }
  | { kind: "ok"; profile: ProfileDto };

export function ProfileView({ username }: { username: string }) {
  const { status, me } = useAuth();
  const router = useRouter();
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [catalog, setCatalog] = useState<InterestDto[]>([]);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [confirmBlock, setConfirmBlock] = useState(false);
  const [muted, setMuted] = useState(false);
  const [inviting, setInviting] = useState(false);

  const fetchProfile = useCallback(async () => {
    try {
      setLoad({ kind: "ok", profile: (await idApi.profile(username)).profile });
    } catch (e) {
      setLoad(
        e instanceof IdentityError && e.status === 404 ? { kind: "notFound" } : { kind: "error" },
      );
    }
  }, [username]);

  // Reload when sign-in state changes: what you may see depends on who you are.
  // biome-ignore lint/correctness/useExhaustiveDependencies: refetch when the viewer changes
  useEffect(() => {
    if (status === "loading") return;
    setLoad({ kind: "loading" });
    void fetchProfile();
  }, [fetchProfile, status, me?.id]);
  useEffect(() => {
    idApi
      .interests()
      .then((r) => setCatalog(r.items))
      .catch(() => undefined);
  }, []);

  const signedInNow = status === "signedIn";
  useEffect(() => {
    if (!signedInNow) return;
    safetyApi
      .mutes()
      .then((r) =>
        setMuted(r.items.some((m) => m.username.toLowerCase() === username.toLowerCase())),
      )
      .catch(() => undefined);
  }, [signedInNow, username]);

  const visited = load.kind === "ok" && !load.profile.isSelf ? load.profile.username : null;
  useEffect(() => {
    if (visited && status === "signedIn") tracker.profileVisit(visited);
  }, [visited, status]);

  if (load.kind === "loading") return <StatePanel kind="loading" title="Loading profile…" />;
  if (load.kind === "notFound")
    return (
      <StatePanel
        kind="empty"
        title="We couldn't find that person"
        description="They may have changed their username, or this account isn't visible to you."
        action={
          <ButtonLink href="/" variant="secondary">
            Back home
          </ButtonLink>
        }
      />
    );
  if (load.kind === "error")
    return (
      <StatePanel
        kind="error"
        title="We couldn't load this profile"
        description="Check your connection and try again."
        action={
          <Button
            onClick={() => {
              setLoad({ kind: "loading" });
              void fetchProfile();
            }}
          >
            Try again
          </Button>
        }
      />
    );

  const p = load.profile;
  const rel = p.relationship;
  const signedIn = status === "signedIn";
  const label = (slug: string) => catalog.find((c) => c.slug === slug)?.label ?? slug;

  async function act(fn: () => Promise<unknown>, okNote?: string) {
    if (!signedIn) return router.push(`/login?next=${encodeURIComponent(`/u/${username}`)}`);
    setBusy(true);
    setNote(null);
    try {
      await fn();
      if (okNote) setNote(okNote);
      await fetchProfile();
    } catch (e) {
      setNote(e instanceof IdentityError ? e.message : "That didn't work. Please try again.");
    } finally {
      setBusy(false);
    }
  }
  async function share() {
    try {
      if (navigator.share)
        await navigator.share({ title: `${p.displayName} on VEYA`, url: p.shareUrl });
      else {
        await navigator.clipboard.writeText(p.shareUrl);
        setNote("Profile link copied.");
      }
    } catch {
      /* the person closed the share sheet */
    }
  }

  return (
    <div className={styles.stack}>
      <section className={styles.section} aria-label="Profile">
        <div className={styles.hero}>
          <div className={styles.heroTop}>
            <Avatar name={p.displayName} src={mediaSrc(p.avatarUrl)} size="lg" />
            <div>
              <h1 className={styles.title} style={{ margin: 0 }}>
                {p.displayName}
              </h1>
              <p className={styles.muted}>
                @{p.username}
                {p.countryCode ? ` · ${countryName(p.countryCode)}` : ""}
              </p>
            </div>
          </div>
          {p.counts ? (
            <ul className={styles.counts} aria-label="Connections">
              <li>
                <Link href={`/u/${username}/followers`}>
                  <strong>{p.counts.followers}</strong>{" "}
                  <span className={styles.muted}>
                    {p.counts.followers === 1 ? "follower" : "followers"}
                  </span>
                </Link>
              </li>
              <li>
                <Link href={`/u/${username}/following`}>
                  <strong>{p.counts.following}</strong>{" "}
                  <span className={styles.muted}>following</span>
                </Link>
              </li>
            </ul>
          ) : null}
          {p.bio ? <p className={styles.bio}>{p.bio}</p> : null}
          <div className={styles.actions}>
            {p.isSelf ? (
              <ButtonLink href="/settings" variant="secondary">
                Edit profile
              </ButtonLink>
            ) : rel?.following ? (
              <Button
                variant="secondary"
                loading={busy}
                onClick={() => act(() => idApi.unfollow(username))}
              >
                Following ✓
              </Button>
            ) : rel?.requested ? (
              <Button
                variant="secondary"
                loading={busy}
                onClick={() => act(() => idApi.unfollow(username))}
              >
                Requested · Cancel
              </Button>
            ) : (
              <Button loading={busy} onClick={() => act(() => idApi.follow(username), "")}>
                Follow
              </Button>
            )}
            {!p.isSelf && signedIn && rel ? (
              rel.invitation?.direction === "received" ? (
                <>
                  <Button
                    loading={busy}
                    onClick={() =>
                      act(
                        () =>
                          idApi.answerInvitation((rel.invitation as { id: string }).id, "accept"),
                        "Invitation accepted.",
                      )
                    }
                  >
                    Accept invitation
                  </Button>
                  <Button
                    variant="ghost"
                    onClick={() =>
                      act(() =>
                        idApi.answerInvitation((rel.invitation as { id: string }).id, "decline"),
                      )
                    }
                  >
                    Not now
                  </Button>
                </>
              ) : rel.invitation?.direction === "sent" ? (
                <Button
                  variant="secondary"
                  loading={busy}
                  onClick={() =>
                    act(
                      () => idApi.answerInvitation((rel.invitation as { id: string }).id, "cancel"),
                      "Invitation cancelled.",
                    )
                  }
                >
                  Invitation sent · Cancel
                </Button>
              ) : rel.canInvite ? (
                <Button onClick={() => setInviting(true)}>Say hello</Button>
              ) : null
            ) : null}
            <Button variant="ghost" onClick={share}>
              Share profile
            </Button>
          </div>
          {inviting ? (
            <InviteSheet
              username={username}
              firstName={p.displayName.split(" ")[0] ?? p.displayName}
              topics={(p.interests ?? []).filter((i) => me?.profile.interests.includes(i))}
              label={label}
              onCancel={() => setInviting(false)}
              onSent={() => {
                setInviting(false);
                setNote("Invitation sent.");
                void fetchProfile();
              }}
            />
          ) : null}
          {note ? (
            <p className={styles.muted} role="status">
              {note}
            </p>
          ) : null}
          {!signedIn && p.access === "limited" ? (
            <p className={styles.muted}>
              <Link href={`/login?next=/u/${username}`} className={styles.inlineLink}>
                Sign in
              </Link>{" "}
              to see more of this profile.
            </p>
          ) : null}
        </div>
      </section>

      {p.access === "limited" ? (
        <StatePanel
          kind="empty"
          title="This profile is private"
          description={`${p.displayName} shares the rest with approved followers. Send a follow request to ask.`}
        />
      ) : (
        <>
          {p.voiceIntro ? (
            <section className={styles.section} aria-label="Voice introduction">
              <h2 className={styles.sectionTitle}>Hear {p.displayName.split(" ")[0]}</h2>
              <div className={styles.actions}>
                <Chip tone={p.voiceIntro.kind === "musical" ? "expressive" : "connection"}>
                  {p.voiceIntro.kind === "musical" ? "Musical voice" : "Natural voice"}
                </Chip>
                <span className={styles.muted}>{p.voiceIntro.seconds}s</span>
              </div>
              {/* biome-ignore lint/a11y/useMediaCaption: personal voice introduction; no transcript exists */}
              <audio
                className={styles.audio}
                controls
                preload="none"
                src={mediaSrc(p.voiceIntro.url)}
              />
            </section>
          ) : null}
          {p.availability &&
          (p.availability.availableNow ||
            p.availability.openToMeeting ||
            p.availability.openToGroups ||
            p.availability.topics.length) ? (
            <section className={styles.section} aria-label="Availability">
              <h2 className={styles.sectionTitle}>Open to talk</h2>
              <div className={styles.chips}>
                {p.availability.availableNow ? <Chip tone="connection">Available now</Chip> : null}
                {p.availability.openToMeeting ? (
                  <Chip tone="connection">Meeting new people</Chip>
                ) : null}
                {p.availability.openToGroups ? (
                  <Chip tone="connection">Group discussions</Chip>
                ) : null}
                {p.availability.topics.map((t) => (
                  <Chip key={t} tone="expressive">
                    {label(t)}
                  </Chip>
                ))}
              </div>
            </section>
          ) : null}
          {p.languages?.length || p.interests?.length || p.openTo?.length ? (
            <section className={styles.section} aria-label="About">
              {p.languages?.length ? (
                <>
                  <h2 className={styles.sectionTitle}>Speaks</h2>
                  <div className={styles.chips}>
                    {p.languages.map((l) => (
                      <Chip key={l} tone="connection">
                        {languageName(l)}
                      </Chip>
                    ))}
                  </div>
                </>
              ) : null}
              {p.interests?.length ? (
                <>
                  <h2 className={styles.sectionTitle}>Interests</h2>
                  <div className={styles.chips}>
                    {p.interests.map((i) => (
                      <Chip key={i} tone="expressive">
                        {label(i)}
                      </Chip>
                    ))}
                  </div>
                </>
              ) : null}
              {p.openTo?.length ? (
                <>
                  <h2 className={styles.sectionTitle}>Open to</h2>
                  <div className={styles.chips}>
                    {p.openTo.map((o) => (
                      <Chip key={o}>{OPEN_TO_LABELS[o] ?? o}</Chip>
                    ))}
                  </div>
                </>
              ) : null}
            </section>
          ) : null}
          <section className={styles.section} aria-label="Posts">
            <h2 className={styles.sectionTitle}>Posts</h2>
            <PostList
              scope="user"
              username={p.username}
              signedIn={signedIn}
              empty={{
                title: "No posts yet",
                description: p.isSelf
                  ? "Share something with your voice, words or a short video."
                  : `${p.displayName} hasn't shared anything you can see yet.`,
              }}
            />
          </section>
        </>
      )}

      {!p.isSelf && signedIn ? (
        <section className={styles.section} aria-label="Safety">
          {confirmBlock ? (
            <>
              <p>
                Block {p.displayName}? You'll both disappear from each other's view and any follows
                are removed. They aren't told.
              </p>
              <div className={styles.actions}>
                <Button
                  variant="secondary"
                  loading={busy}
                  onClick={() =>
                    act(async () => {
                      await idApi.block(username);
                      setConfirmBlock(false);
                    }, "Blocked.")
                  }
                >
                  Yes, block
                </Button>
                <Button variant="ghost" onClick={() => setConfirmBlock(false)}>
                  Cancel
                </Button>
              </div>
            </>
          ) : rel?.blocked ? (
            <Button
              variant="secondary"
              loading={busy}
              onClick={() => act(() => idApi.unblock(username), "Unblocked.")}
            >
              Unblock
            </Button>
          ) : (
            <Button variant="ghost" onClick={() => setConfirmBlock(true)}>
              Block {p.displayName}
            </Button>
          )}
          {!confirmBlock && !rel?.blocked ? (
            <Button
              variant="ghost"
              loading={busy}
              onClick={() =>
                act(
                  async () => {
                    if (muted) await safetyApi.unmute(username);
                    else await safetyApi.mute(username);
                    setMuted(!muted);
                  },
                  muted ? "Unmuted." : "Muted. You won't see their posts. They aren't told.",
                )
              }
            >
              {muted ? `Unmute ${p.displayName}` : `Mute ${p.displayName}`}
            </Button>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
