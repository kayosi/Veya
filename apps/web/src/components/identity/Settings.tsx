"use client";

import type { MeDto, PersonCard, SessionDto } from "@veya/shared";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type FormEvent, useCallback, useEffect, useState } from "react";
import { useAuth } from "@/lib/auth";
import { IdentityError, idApi, mediaSrc } from "@/lib/identity-client";
import { Avatar } from "../Avatar";
import { Button } from "../Button";
import { PushToggle } from "../notifications/PushToggle";
import { StatePanel } from "../StatePanel";
import { TextField } from "../TextField";
import styles from "./identity.module.css";
import { PhotoField } from "./PhotoField";
import { PreferencesForm } from "./PreferencesForm";
import { ProfileFields } from "./ProfileFields";
import { RequireAuth } from "./RequireAuth";
import { VoiceIntroField } from "./VoiceIntroField";

const err = (e: unknown) =>
  e instanceof IdentityError ? e.message : "Something went wrong. Please try again.";

export function Settings() {
  return <RequireAuth>{() => <SettingsBody />}</RequireAuth>;
}

function SettingsBody() {
  const { me, setMe } = useAuth();
  if (!me) return null;
  return (
    <div className={styles.stack}>
      <div className={styles.head}>
        <h1 className={styles.title}>Your account</h1>
        <p className={styles.lead}>
          Signed in as @{me.profile.username} ·{" "}
          <Link href={`/u/${me.profile.username}`} className={styles.inlineLink}>
            View your profile
          </Link>
        </p>
      </div>
      {!me.emailVerified ? <VerifyBanner me={me} /> : null}
      {!me.onboardingCompleted ? (
        <div className={styles.formOk}>
          Your profile isn't visible to others yet.{" "}
          <Link href="/onboarding" className={styles.inlineLink}>
            Finish setting up
          </Link>
        </div>
      ) : null}
      <Section title="Photo & voice introduction">
        <PhotoField me={me} onChange={setMe} />
        <VoiceIntroField me={me} onChange={setMe} />
      </Section>
      <Section title="Profile">
        <UsernameForm me={me} onChange={setMe} />
        <ProfileFields me={me} section="all" onSaved={setMe} />
      </Section>
      <Section title="Privacy & contact">
        <PreferencesForm me={me} section="privacy" onSaved={setMe} />
      </Section>
      <Section title="Notifications">
        <PreferencesForm me={me} section="notifications" onSaved={setMe} />
        <PushToggle />
      </Section>
      <FollowRequests count={me.counts.pendingRequests} />
      <Section title="Sign-in & security">
        <ChangePassword />
        <ChangeEmail me={me} />
        <Sessions />
      </Section>
      <Section title="Blocked people">
        <Blocked />
      </Section>
      <Section title="Safety">
        <p className={styles.lead}>
          <Link href="/settings/standing" className={styles.inlineLink}>
            Account standing, moderation decisions, appeals and muted people
          </Link>
        </p>
      </Section>
      <DeleteAccount />
    </div>
  );
}

const Section = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <section className={styles.section}>
    <h2 className={styles.sectionTitle}>{title}</h2>
    {children}
  </section>
);

function VerifyBanner({ me }: { me: MeDto }) {
  const [sent, setSent] = useState(false);
  return (
    <div className={styles.formOk} role="status">
      Confirm your email (<strong>{me.email}</strong>) to finish your profile and follow people.{" "}
      <button
        type="button"
        className={styles.inlineLink}
        style={{ background: "none", border: 0, cursor: "pointer", padding: 0 }}
        disabled={sent}
        onClick={async () => {
          await idApi.resendVerification(me.email).catch(() => undefined);
          setSent(true);
        }}
      >
        {sent ? "New link sent" : "Send a new link"}
      </button>
    </div>
  );
}

function UsernameForm({ me, onChange }: { me: MeDto; onChange: (m: MeDto) => void }) {
  const [username, setUsername] = useState(me.profile.username);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [ok, setOk] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(undefined);
    setOk(false);
    try {
      onChange((await idApi.updateUsername(username.trim().toLowerCase())).user);
      setOk(true);
    } catch (x) {
      setError(err(x));
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className={styles.form} onSubmit={submit}>
      <TextField
        label="Username"
        value={username}
        onChange={(e) => setUsername(e.target.value)}
        autoCapitalize="none"
        spellCheck={false}
        error={error}
        hint="You can change it once every 30 days. Your old profile link stops working."
      />
      <div className={styles.actions}>
        <Button
          type="submit"
          variant="secondary"
          loading={busy}
          disabled={username === me.profile.username}
        >
          Change username
        </Button>
        {ok ? (
          <span role="status" className={styles.muted}>
            Updated ✓
          </span>
        ) : null}
      </div>
    </form>
  );
}

function ChangePassword() {
  const [cur, setCur] = useState("");
  const [next, setNext] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      await idApi.changePassword(cur, next);
      setCur("");
      setNext("");
      setMsg({ ok: true, text: "Password changed. Other devices were signed out." });
    } catch (x) {
      setMsg({ ok: false, text: err(x) });
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className={styles.form} onSubmit={submit}>
      <h3>Change password</h3>
      <TextField
        label="Current password"
        type="password"
        autoComplete="current-password"
        value={cur}
        onChange={(e) => setCur(e.target.value)}
      />
      <TextField
        label="New password"
        type="password"
        autoComplete="new-password"
        value={next}
        onChange={(e) => setNext(e.target.value)}
        hint="At least 10 characters."
      />
      {msg ? (
        <div
          className={msg.ok ? styles.formOk : styles.formError}
          role={msg.ok ? "status" : "alert"}
        >
          {msg.text}
        </div>
      ) : null}
      <div className={styles.actions}>
        <Button type="submit" variant="secondary" loading={busy} disabled={!cur || !next}>
          Change password
        </Button>
      </div>
    </form>
  );
}

function ChangeEmail({ me }: { me: MeDto }) {
  const [email, setEmail] = useState("");
  const [pw, setPw] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      await idApi.changeEmail(email.trim(), pw);
      setPw("");
      setMsg({
        ok: true,
        text: "If that address can be used, we've sent it a confirmation link. Your email changes only after you confirm.",
      });
    } catch (x) {
      setMsg({ ok: false, text: err(x) });
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className={styles.form} onSubmit={submit}>
      <h3>Change email</h3>
      <p className={styles.muted}>Current: {me.email}</p>
      <TextField
        label="New email"
        type="email"
        autoComplete="email"
        value={email}
        onChange={(e) => setEmail(e.target.value)}
      />
      <TextField
        label="Your password"
        type="password"
        autoComplete="current-password"
        value={pw}
        onChange={(e) => setPw(e.target.value)}
      />
      {msg ? (
        <div
          className={msg.ok ? styles.formOk : styles.formError}
          role={msg.ok ? "status" : "alert"}
        >
          {msg.text}
        </div>
      ) : null}
      <div className={styles.actions}>
        <Button type="submit" variant="secondary" loading={busy} disabled={!email || !pw}>
          Send confirmation
        </Button>
      </div>
    </form>
  );
}

function Sessions() {
  const { logout } = useAuth();
  const router = useRouter();
  const [items, setItems] = useState<SessionDto[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(
    () =>
      idApi
        .sessions()
        .then((r) => setItems(r.items))
        .catch((e) => setError(err(e))),
    [],
  );
  useEffect(() => {
    void load();
  }, [load]);
  return (
    <div className={styles.stack}>
      <h3>Where you're signed in</h3>
      {error ? (
        <div className={styles.formError} role="alert">
          {error}
        </div>
      ) : null}
      {!items ? (
        <StatePanel compact kind="loading" title="Loading devices…" />
      ) : (
        <ul className={styles.list}>
          {items.map((s) => (
            <li key={s.id} className={styles.listItem}>
              <span>
                {(s.userAgent ?? "Unknown device").slice(0, 60)}
                {s.current ? " · this device" : ""}
                <br />
                <span className={styles.muted}>
                  Last active {new Date(s.lastSeenAt).toLocaleString()}
                  {s.ipHint ? ` · network ${s.ipHint}` : ""}
                </span>
              </span>
              {s.current ? null : (
                <Button
                  variant="ghost"
                  onClick={async () => {
                    await idApi.revokeSession(s.id).catch(() => undefined);
                    void load();
                  }}
                >
                  Sign out
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      <div className={styles.actions}>
        <Button
          variant="secondary"
          onClick={async () => {
            await idApi.revokeOtherSessions().catch(() => undefined);
            void load();
          }}
        >
          Sign out other devices
        </Button>
        <Button
          variant="ghost"
          onClick={async () => {
            await logout();
            router.replace("/");
          }}
        >
          Sign out
        </Button>
      </div>
    </div>
  );
}

function PeopleList({
  load,
  empty,
  action,
}: {
  load: () => Promise<{ items: PersonCard[] }>;
  empty: string;
  action: (p: PersonCard, reload: () => void) => React.ReactNode;
}) {
  const [items, setItems] = useState<PersonCard[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(() => {
    load()
      .then((r) => setItems(r.items))
      .catch((e) => setError(err(e)));
  }, [load]);
  useEffect(reload, [reload]);
  if (error)
    return (
      <div className={styles.formError} role="alert">
        {error}
      </div>
    );
  if (!items) return <StatePanel compact kind="loading" title="Loading…" />;
  if (items.length === 0) return <StatePanel compact kind="empty" title={empty} />;
  return (
    <ul className={styles.list}>
      {items.map((p) => (
        <li key={p.username} className={styles.listItem}>
          <Link href={`/u/${p.username}`} className={styles.person}>
            <Avatar name={p.displayName} src={mediaSrc(p.avatarUrl)} size="sm" />
            <span>
              {p.displayName} <span className={styles.muted}>@{p.username}</span>
            </span>
          </Link>
          {action(p, reload)}
        </li>
      ))}
    </ul>
  );
}

function Blocked() {
  const load = useCallback(() => idApi.blocks(), []);
  return (
    <PeopleList
      load={load}
      empty="You haven't blocked anyone."
      action={(p, reload) => (
        <Button
          variant="secondary"
          onClick={async () => {
            await idApi.unblock(p.username).catch(() => undefined);
            reload();
          }}
        >
          Unblock
        </Button>
      )}
    />
  );
}

function FollowRequests({ count }: { count: number }) {
  const load = useCallback(() => idApi.followRequests(), []);
  if (count === 0) return null;
  return (
    <Section title={`Follow requests (${count})`}>
      <PeopleList
        load={load}
        empty="No pending requests."
        action={(p, reload) => (
          <span className={styles.actions}>
            <Button
              onClick={async () => {
                await idApi.answerRequest(p.username, true).catch(() => undefined);
                reload();
              }}
            >
              Accept
            </Button>
            <Button
              variant="ghost"
              onClick={async () => {
                await idApi.answerRequest(p.username, false).catch(() => undefined);
                reload();
              }}
            >
              Decline
            </Button>
          </span>
        )}
      />
    </Section>
  );
}

function DeleteAccount() {
  const router = useRouter();
  const { logout } = useAuth();
  const [open, setOpen] = useState(false);
  const [pw, setPw] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await idApi.deleteAccount(pw);
      await logout().catch(() => undefined);
      router.replace("/");
    } catch (x) {
      setError(err(x));
      setBusy(false);
    }
  }
  return (
    <section className={`${styles.section} ${styles.danger}`}>
      <h2 className={styles.sectionTitle}>Delete account</h2>
      {!open ? (
        <>
          <p>
            Your profile disappears immediately and everything is permanently deleted after 30 days,
            including your photo and voice introduction. Sign in during that time to change your
            mind.
          </p>
          <div className={styles.actions}>
            <Button variant="secondary" onClick={() => setOpen(true)}>
              Delete my account…
            </Button>
          </div>
        </>
      ) : (
        <form className={styles.form} onSubmit={submit}>
          <TextField
            label="Enter your password to confirm"
            type="password"
            autoComplete="current-password"
            value={pw}
            onChange={(e) => setPw(e.target.value)}
          />
          {error ? (
            <div className={styles.formError} role="alert">
              {error}
            </div>
          ) : null}
          <div className={styles.actions}>
            <Button type="submit" loading={busy} disabled={!pw}>
              Delete my account
            </Button>
            <Button variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
          </div>
        </form>
      )}
    </section>
  );
}
