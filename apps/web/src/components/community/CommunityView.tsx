"use client";

import type { CommunityDto, CommunityMemberDto, ModLogEntry } from "@veya/shared";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { useAuth } from "@/lib/auth";
import { communityApi } from "@/lib/community-client";
import { IdentityError, mediaSrc } from "@/lib/identity-client";
import { Avatar } from "../Avatar";
import { Button, ButtonLink } from "../Button";
import { PostList } from "../express/FeedPage";
import { StatePanel } from "../StatePanel";
import styles from "./community.module.css";

type Tab = "discussions" | "about" | "people" | "moderation";
const msg = (e: unknown, f: string) => (e instanceof IdentityError ? e.message : f);

export function CommunityView({ slug }: { slug: string }) {
  const { status } = useAuth();
  const signedIn = status === "signedIn";
  const router = useRouter();
  const [c, setC] = useState<CommunityDto | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "missing" | "error">("loading");
  const [tab, setTab] = useState<Tab>("discussions");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setC((await communityApi.get(slug)).community);
      setState("ready");
    } catch (e) {
      setState(e instanceof IdentityError && e.status === 404 ? "missing" : "error");
    }
  }, [slug]);
  useEffect(() => {
    if (status === "loading") return;
    setState("loading");
    void load();
  }, [load, status]);

  const act = async (fn: () => Promise<unknown>, after?: () => void) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      if (after) after();
      else await load();
    } catch (e) {
      setError(msg(e, "That didn't work. Please try again."));
    } finally {
      setBusy(false);
    }
  };

  if (state === "loading") return <StatePanel kind="loading" title="Loading…" />;
  if (state === "missing" || !c)
    return state === "error" ? (
      <StatePanel
        kind="error"
        title="We couldn't load this community"
        description="Check your connection and try again."
        action={<Button onClick={() => void load()}>Try again</Button>}
      />
    ) : (
      <StatePanel
        kind="empty"
        title="We couldn't find that community"
        description="It may have been removed, or the address is wrong."
        action={<ButtonLink href="/communities">Browse communities</ButtonLink>}
      />
    );

  const st = c.me.status;
  const member = st === "active";
  const tabs: Tab[] = [
    "discussions",
    "about",
    "people",
    ...(c.canModerate ? (["moderation"] as const) : []),
  ];

  return (
    <div className={styles.page}>
      <header className={styles.form}>
        <div className={styles.head}>
          <div>
            <h1>{c.name}</h1>
            <span className={styles.muted}>
              {c.kind === "space" ? "Conversation space" : "Community"} ·{" "}
              {c.access === "private" ? "Private" : "Public"} · {c.memberCount}/{c.maxMembers}{" "}
              members
            </span>
          </div>
          <div className={styles.row}>
            {!signedIn ? <ButtonLink href="/login">Sign in to join</ButtonLink> : null}
            {signedIn && st === null ? (
              <Button disabled={busy} onClick={() => void act(() => communityApi.join(slug))}>
                {c.access === "private" ? "Ask to join" : "Join"}
              </Button>
            ) : null}
            {st === "invited" ? (
              <Button disabled={busy} onClick={() => void act(() => communityApi.join(slug))}>
                Accept invitation
              </Button>
            ) : null}
            {st === "pending" ? <span className={styles.tag}>Request sent</span> : null}
            {(member || st === "pending" || st === "invited") && c.me.role !== "owner" ? (
              <Button
                variant="secondary"
                disabled={busy}
                onClick={() =>
                  void act(
                    () => communityApi.leave(slug),
                    () => void load(),
                  )
                }
              >
                {member ? "Leave" : st === "pending" ? "Cancel request" : "Decline"}
              </Button>
            ) : null}
          </div>
        </div>
        {c.description ? <p>{c.description}</p> : null}
        {c.topics.length > 0 ? (
          <div className={styles.row}>
            {c.topics.map((t) => (
              <span key={t} className={styles.tag}>
                {t}
              </span>
            ))}
          </div>
        ) : null}
        {st === "banned" ? (
          <p role="status" className={styles.muted}>
            You can't join this community.
          </p>
        ) : null}
        {error ? (
          <p role="alert" className={styles.error}>
            {error}
          </p>
        ) : null}
      </header>

      {!c.canView ? (
        <StatePanel
          kind="empty"
          title="This community is private"
          description="Ask to join. A moderator will look at your request. Discussions and members are visible only to members."
        />
      ) : (
        <>
          <div className={styles.tabs} role="tablist" aria-label="Community sections">
            {tabs.map((t) => (
              <button
                key={t}
                type="button"
                role="tab"
                aria-selected={tab === t}
                className={`${styles.tab} ${tab === t ? styles.tabOn : ""}`}
                onClick={() => setTab(t)}
              >
                {t[0]?.toUpperCase()}
                {t.slice(1)}
              </button>
            ))}
          </div>
          {tab === "discussions" ? (
            <>
              {c.canPost ? (
                <div className={styles.row}>
                  <ButtonLink href={`/express/new?community=${encodeURIComponent(slug)}`}>
                    Start a discussion
                  </ButtonLink>
                  <label className={styles.row}>
                    <input
                      type="checkbox"
                      checked={c.me.notifyDiscussions}
                      disabled={busy}
                      onChange={(e) =>
                        void act(() =>
                          communityApi.settings(slug, { notifyDiscussions: e.target.checked }),
                        )
                      }
                    />
                    <span className={styles.muted}>Tell me about new discussions</span>
                  </label>
                </div>
              ) : (
                <p className={styles.muted}>Join to start or reply to discussions.</p>
              )}
              <PostList
                scope="community"
                community={slug}
                signedIn={signedIn}
                moderator={c.canModerate}
                empty={{
                  title: "No discussions yet",
                  description: c.canPost
                    ? "Be the first to start one, by voice or in writing."
                    : "Nothing has been shared here yet.",
                }}
              />
            </>
          ) : null}
          {tab === "about" ? <About c={c} /> : null}
          {tab === "people" ? <People slug={slug} c={c} onChanged={() => void load()} /> : null}
          {tab === "moderation" && c.canModerate ? (
            <Moderation
              slug={slug}
              c={c}
              onChanged={() => void load()}
              onGone={() => router.push("/communities")}
            />
          ) : null}
        </>
      )}
    </div>
  );
}

function About({ c }: { c: CommunityDto }) {
  return (
    <section className={styles.form}>
      <h2>Rules</h2>
      {c.rules && c.rules.length > 0 ? (
        <ol className={styles.rules}>
          {c.rules.map((r) => (
            <li key={r.title}>
              <strong>{r.title}</strong>
              {r.body ? <div className={styles.muted}>{r.body}</div> : null}
            </li>
          ))}
        </ol>
      ) : (
        <p className={styles.muted}>No rules have been written yet.</p>
      )}
    </section>
  );
}

function usePaged<T>(
  fetch: (cursor: string | null) => Promise<{ items: T[]; nextCursor: string | null }>,
) {
  const [items, setItems] = useState<T[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const load = useCallback(
    async (cursor: string | null = null) => {
      try {
        const p = await fetch(cursor);
        setItems((l) => (cursor ? [...l, ...p.items] : p.items));
        setNext(p.nextCursor);
        setState("ready");
      } catch {
        setState("error");
      }
    },
    [fetch],
  );
  useEffect(() => {
    setState("loading");
    void load();
  }, [load]);
  return { items, next, state, load, setItems };
}

function People({ slug, c, onChanged }: { slug: string; c: CommunityDto; onChanged: () => void }) {
  const fetchPage = useCallback(
    async (cursor: string | null) => {
      const p = await communityApi.members(slug, "members", cursor);
      return { items: p.items, nextCursor: p.nextCursor };
    },
    [slug],
  );
  const { items, next, state, load } = usePaged<CommunityMemberDto>(fetchPage);
  const [error, setError] = useState<string | null>(null);
  const owner = c.me.role === "owner";
  const run = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
      await load();
      onChanged();
    } catch (e) {
      setError(msg(e, "That didn't work. Please try again."));
    }
  };
  if (state === "loading") return <StatePanel kind="loading" title="Loading…" />;
  if (state === "error")
    return (
      <StatePanel
        kind="error"
        title="We couldn't load members"
        action={<Button onClick={() => void load()}>Try again</Button>}
      />
    );
  return (
    <section className={styles.form}>
      {error ? (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      ) : null}
      <ul className={styles.list}>
        {items.map((m) => (
          <li key={m.username} className={styles.person}>
            <Avatar name={m.displayName} src={mediaSrc(m.avatarUrl ?? undefined)} size="sm" />
            <Link href={`/u/${m.username}`}>
              <strong>{m.displayName}</strong>{" "}
              <span className={styles.muted}>
                @{m.username}
                {m.role !== "member" ? ` · ${m.role}` : ""}
              </span>
            </Link>
            {owner && m.role !== "owner" ? (
              <Button
                variant="ghost"
                onClick={() =>
                  void run(() =>
                    communityApi.setRole(
                      slug,
                      m.username,
                      m.role === "moderator" ? "member" : "moderator",
                    ),
                  )
                }
              >
                {m.role === "moderator" ? "Make member" : "Make moderator"}
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
      {next ? (
        <Button variant="secondary" onClick={() => void load(next)}>
          Show more
        </Button>
      ) : null}
    </section>
  );
}

function Moderation({
  slug,
  c,
  onChanged,
  onGone,
}: {
  slug: string;
  c: CommunityDto;
  onChanged: () => void;
  onGone: () => void;
}) {
  const [view, setView] = useState<"requests" | "banned" | "log" | "invite" | "edit">("requests");
  void onGone;
  return (
    <section className={styles.form}>
      <div className={styles.tabs} role="toolbar" aria-label="Moderation">
        {(["requests", "banned", "log", "invite", "edit"] as const).map((v) => (
          <button
            key={v}
            type="button"
            aria-pressed={view === v}
            className={`${styles.tab} ${view === v ? styles.tabOn : ""}`}
            onClick={() => setView(v)}
          >
            {
              {
                requests: "Requests",
                banned: "Banned",
                log: "Log",
                invite: "Invite",
                edit: "Edit",
              }[v]
            }
          </button>
        ))}
      </div>
      {view === "requests" ? (
        <MemberQueue slug={slug} kind="requests" onChanged={onChanged} />
      ) : null}
      {view === "banned" ? <MemberQueue slug={slug} kind="banned" onChanged={onChanged} /> : null}
      {view === "log" ? <Log slug={slug} /> : null}
      {view === "invite" ? <Invite slug={slug} /> : null}
      {view === "edit" ? <Edit slug={slug} c={c} onChanged={onChanged} /> : null}
    </section>
  );
}

function MemberQueue({
  slug,
  kind,
  onChanged,
}: {
  slug: string;
  kind: "requests" | "banned";
  onChanged: () => void;
}) {
  const fetchPage = useCallback(
    async (cursor: string | null) => {
      const p = await communityApi.members(slug, kind, cursor);
      return { items: p.items, nextCursor: p.nextCursor };
    },
    [slug, kind],
  );
  const { items, next, state, load } = usePaged<CommunityMemberDto>(fetchPage);
  const [error, setError] = useState<string | null>(null);
  const run = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
      await load();
      onChanged();
    } catch (e) {
      setError(msg(e, "That didn't work. Please try again."));
    }
  };
  if (state === "loading") return <StatePanel kind="loading" title="Loading…" compact />;
  if (state === "error")
    return (
      <StatePanel
        kind="error"
        title="We couldn't load this list"
        compact
        action={<Button onClick={() => void load()}>Try again</Button>}
      />
    );
  if (items.length === 0)
    return (
      <StatePanel
        kind="empty"
        compact
        title={kind === "requests" ? "No requests waiting" : "Nobody is banned"}
      />
    );
  return (
    <>
      {error ? (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      ) : null}
      <ul className={styles.list}>
        {items.map((m) => (
          <li key={m.username} className={styles.person}>
            <Avatar name={m.displayName} src={mediaSrc(m.avatarUrl ?? undefined)} size="sm" />
            <Link href={`/u/${m.username}`}>
              <strong>{m.displayName}</strong> <span className={styles.muted}>@{m.username}</span>
            </Link>
            {kind === "requests" ? (
              <>
                <Button onClick={() => void run(() => communityApi.approve(slug, m.username))}>
                  Approve
                </Button>
                <Button
                  variant="secondary"
                  onClick={() => void run(() => communityApi.deny(slug, m.username))}
                >
                  Decline
                </Button>
              </>
            ) : (
              <Button
                variant="secondary"
                onClick={() => void run(() => communityApi.unban(slug, m.username))}
              >
                Unban
              </Button>
            )}
          </li>
        ))}
      </ul>
      {next ? (
        <Button variant="secondary" onClick={() => void load(next)}>
          Show more
        </Button>
      ) : null}
    </>
  );
}

function Log({ slug }: { slug: string }) {
  const fetchPage = useCallback(
    async (cursor: string | null) => {
      const p = await communityApi.log(slug, cursor);
      return { items: p.items, nextCursor: p.nextCursor };
    },
    [slug],
  );
  const { items, next, state, load } = usePaged<ModLogEntry>(fetchPage);
  if (state === "loading") return <StatePanel kind="loading" title="Loading…" compact />;
  if (state === "error")
    return (
      <StatePanel
        kind="error"
        compact
        title="We couldn't load the log"
        action={<Button onClick={() => void load()}>Try again</Button>}
      />
    );
  if (items.length === 0)
    return <StatePanel kind="empty" compact title="Nothing has been moderated yet" />;
  return (
    <>
      <ul className={styles.list}>
        {items.map((e) => (
          <li key={e.id} className={styles.person}>
            <span>
              <strong>{e.action.replace("_", " ")}</strong>
              {e.target ? ` · @${e.target.username}` : ""} · by{" "}
              {e.actor ? `@${e.actor.username}` : "a former moderator"}
              {e.note ? <span className={styles.muted}> — {e.note}</span> : null}
              <span className={styles.muted}> · {new Date(e.at).toLocaleString()}</span>
            </span>
          </li>
        ))}
      </ul>
      {next ? (
        <Button variant="secondary" onClick={() => void load(next)}>
          Show more
        </Button>
      ) : null}
    </>
  );
}

function Invite({ slug }: { slug: string }) {
  const [username, setUsername] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  return (
    <form
      className={styles.form}
      onSubmit={(e) => {
        e.preventDefault();
        setBusy(true);
        setNote(null);
        communityApi
          .invite(slug, username.trim().replace(/^@/, ""))
          .then(() => {
            setNote({ ok: true, text: "Invitation sent." });
            setUsername("");
          })
          .catch((err) =>
            setNote({ ok: false, text: msg(err, "We couldn't send that invitation.") }),
          )
          .finally(() => setBusy(false));
      }}
    >
      <label>
        <span className={styles.muted}>Username</span>
        <input
          className={styles.field}
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          disabled={busy}
        />
      </label>
      {note ? (
        <p role={note.ok ? "status" : "alert"} className={note.ok ? styles.muted : styles.error}>
          {note.text}
        </p>
      ) : null}
      <Button type="submit" disabled={busy || username.trim() === ""}>
        Send invitation
      </Button>
    </form>
  );
}

function Edit({ slug, c, onChanged }: { slug: string; c: CommunityDto; onChanged: () => void }) {
  const owner = c.me.role === "owner";
  const [description, setDescription] = useState(c.description);
  const [topics, setTopics] = useState(c.topics.join(" "));
  const [access, setAccess] = useState(c.access);
  const [rules, setRules] = useState(c.rules ?? []);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  return (
    <form
      className={styles.form}
      onSubmit={(e) => {
        e.preventDefault();
        setBusy(true);
        setNote(null);
        communityApi
          .update(slug, {
            description: description.trim(),
            topics: topics
              .split(/[\s,]+/)
              .map((t) => t.replace(/^#/, "").toLowerCase())
              .filter(Boolean),
            rules: rules.filter((r) => r.title.trim()),
            ...(owner ? { access } : {}),
          })
          .then(() => {
            setNote({ ok: true, text: "Saved." });
            onChanged();
          })
          .catch((err) => setNote({ ok: false, text: msg(err, "We couldn't save that.") }))
          .finally(() => setBusy(false));
      }}
    >
      <label>
        <span className={styles.muted}>About</span>
        <textarea
          className={styles.field}
          rows={3}
          maxLength={500}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          disabled={busy}
        />
      </label>
      <label>
        <span className={styles.muted}>Topics</span>
        <input
          className={styles.field}
          value={topics}
          onChange={(e) => setTopics(e.target.value)}
          disabled={busy}
        />
      </label>
      {owner ? (
        <label>
          <span className={styles.muted}>Who can join</span>
          <select
            className={styles.field}
            value={access}
            onChange={(e) => setAccess(e.target.value as "public" | "private")}
            disabled={busy}
          >
            <option value="public">Public</option>
            <option value="private">Private</option>
          </select>
        </label>
      ) : null}
      {rules.map((r, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: rules have no id
        <div key={i} className={styles.form}>
          <input
            className={styles.field}
            aria-label={`Rule ${i + 1}`}
            value={r.title}
            maxLength={60}
            onChange={(e) =>
              setRules((l) => l.map((x, j) => (j === i ? { ...x, title: e.target.value } : x)))
            }
            disabled={busy}
          />
          <input
            className={styles.field}
            aria-label={`Rule ${i + 1} details`}
            value={r.body}
            maxLength={300}
            onChange={(e) =>
              setRules((l) => l.map((x, j) => (j === i ? { ...x, body: e.target.value } : x)))
            }
            disabled={busy}
          />
        </div>
      ))}
      {rules.length < 10 ? (
        <Button
          variant="secondary"
          onClick={() => setRules((l) => [...l, { title: "", body: "" }])}
          disabled={busy}
        >
          Add a rule
        </Button>
      ) : null}
      {note ? (
        <p role={note.ok ? "status" : "alert"} className={note.ok ? styles.muted : styles.error}>
          {note.text}
        </p>
      ) : null}
      <Button type="submit" disabled={busy}>
        {busy ? "Saving…" : "Save"}
      </Button>
    </form>
  );
}
