"use client";

import type {
  ReportDetail,
  ReportQueueItem,
  ResolveReportInput,
  StaffAppealItem,
} from "@veya/shared";
import { useCallback, useEffect, useState } from "react";
import { IdentityError } from "@/lib/identity-client";
import { staffApi } from "@/lib/safety-client";
import { Button } from "../Button";
import { RequireAuth } from "../identity/RequireAuth";
import { StatePanel } from "../StatePanel";
import styles from "./safety.module.css";

/** Only shown to staff: the API answers 404 to everyone else, and this page then shows nothing. */
export function StaffConsole() {
  return <RequireAuth>{() => <Gate />}</RequireAuth>;
}

function Gate() {
  const [role, setRole] = useState<"moderator" | "admin" | null | "loading">("loading");
  useEffect(() => {
    staffApi
      .me()
      .then((r) => setRole(r.role))
      .catch(() => setRole(null));
  }, []);
  if (role === "loading") return <StatePanel kind="loading" title="Loading…" />;
  if (!role)
    return <StatePanel kind="empty" title="Page not found" description="There's nothing here." />;
  return <Console role={role} />;
}

function Console({ role }: { role: "moderator" | "admin" }) {
  const [tab, setTab] = useState<"reports" | "appeals">("reports");
  return (
    <div className={styles.page}>
      <h1>Moderation</h1>
      <p className={styles.muted}>Signed in as {role}. Everything you open or decide is logged.</p>
      <div className={styles.tabs} role="tablist">
        {(["reports", "appeals"] as const).map((t) => (
          <button
            key={t}
            type="button"
            role="tab"
            aria-selected={tab === t}
            className={`${styles.tab} ${tab === t ? styles.tabOn : ""}`}
            onClick={() => setTab(t)}
          >
            {t === "reports" ? "Reports" : "Appeals"}
          </button>
        ))}
      </div>
      {tab === "reports" ? <Reports role={role} /> : <Appeals />}
    </div>
  );
}

const label = (s: string) => s.replaceAll("_", " ");

function Reports({ role }: { role: "moderator" | "admin" }) {
  const [items, setItems] = useState<ReportQueueItem[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [error, setError] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const load = useCallback(async (more: string | null) => {
    try {
      const r = await staffApi.reports(more);
      setItems((p) => (more && p ? [...p, ...r.items] : r.items));
      setCursor(r.nextCursor);
      setError(false);
    } catch {
      setError(true);
    }
  }, []);
  useEffect(() => {
    void load(null);
  }, [load]);

  if (openId)
    return (
      <ReportView
        id={openId}
        role={role}
        onClose={(changed) => {
          setOpenId(null);
          if (changed) void load(null);
        }}
      />
    );
  if (error)
    return (
      <StatePanel
        kind="error"
        title="Couldn't load reports"
        action={<Button onClick={() => void load(null)}>Try again</Button>}
      />
    );
  if (!items) return <StatePanel kind="loading" title="Loading…" />;
  if (items.length === 0)
    return <StatePanel kind="empty" title="Queue is clear" description="No open reports." />;
  return (
    <>
      <ul className={styles.list}>
        {items.map((r) => (
          <li key={r.id} className={styles.card}>
            <div className={styles.row}>
              <span className={`${styles.tag} ${r.priority === "urgent" ? styles.urgent : ""}`}>
                {r.priority}
              </span>
              <strong>{label(r.reason)}</strong>
              <span className={styles.muted}>
                {r.target}
                {r.targetUsername ? ` · @${r.targetUsername}` : ""} · {r.reportsAboutPerson}{" "}
                report(s) on this person
                {r.hasEvidenceAudio ? " · audio" : ""}
              </span>
            </div>
            <div>
              <Button variant="secondary" onClick={() => setOpenId(r.id)}>
                Review
              </Button>
            </div>
          </li>
        ))}
      </ul>
      {cursor ? (
        <Button variant="ghost" onClick={() => void load(cursor)}>
          Load more
        </Button>
      ) : null}
    </>
  );
}

type Outcome = ResolveReportInput["outcome"];

function ReportView({
  id,
  role,
  onClose,
}: {
  id: string;
  role: "moderator" | "admin";
  onClose: (changed: boolean) => void;
}) {
  const [d, setD] = useState<ReportDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<Outcome>("dismiss");
  const [publicReason, setPublicReason] = useState("");
  const [note, setNote] = useState("");
  const [scope, setScope] = useState<"posting" | "messaging" | "calls" | "invitations">(
    "messaging",
  );
  const [days, setDays] = useState(7);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    staffApi.report(id).then(setD, () => setError("Couldn't load this report."));
  }, [id]);

  const needsReason = outcome !== "dismiss";
  const submit = () => {
    const base = { note: note.trim() || undefined };
    const body: ResolveReportInput =
      outcome === "dismiss"
        ? { outcome, ...base }
        : outcome === "warn" || outcome === "remove_content"
          ? { outcome, publicReason: publicReason.trim(), ...base }
          : outcome === "restrict"
            ? { outcome, scope, days, publicReason: publicReason.trim(), ...base }
            : { outcome, days, publicReason: publicReason.trim(), ...base };
    setBusy(true);
    setError(null);
    staffApi
      .resolve(id, body)
      .then(() => onClose(true))
      .catch((e) =>
        setError(e instanceof IdentityError ? e.message : "Couldn't record the decision."),
      )
      .finally(() => setBusy(false));
  };

  if (!d)
    return error ? (
      <p role="alert" className={styles.error}>
        {error}
      </p>
    ) : (
      <StatePanel kind="loading" title="Loading…" />
    );
  return (
    <div className={styles.form}>
      <Button variant="ghost" onClick={() => onClose(false)}>
        ← Back to queue
      </Button>
      <div className={styles.card}>
        <div className={styles.row}>
          <span className={`${styles.tag} ${d.priority === "urgent" ? styles.urgent : ""}`}>
            {d.priority}
          </span>
          <strong>{label(d.reason)}</strong>
          <span className={styles.muted}>
            {d.target}
            {d.targetUsername ? ` · @${d.targetUsername}` : ""}
          </span>
        </div>
        {d.details ? <p>{d.details}</p> : <p className={styles.muted}>No details given.</p>}
        {d.snapshot ? (
          <pre className={styles.pre}>{JSON.stringify(d.snapshot, null, 2)}</pre>
        ) : null}
        {d.hasEvidenceAudio ? (
          // biome-ignore lint/a11y/useMediaCaption: evidence recording, no transcript exists
          <audio controls preload="none" src={staffApi.audioUrl(d.id)} />
        ) : null}
        {d.priorActions.length ? (
          <div>
            <strong>Earlier actions on this person</strong>
            <ul>
              {d.priorActions.map((a) => (
                <li key={`${a.createdAt}-${a.kind}`} className={styles.muted}>
                  {a.kind} · {new Date(a.createdAt).toLocaleDateString()} · {a.reason}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
      <form
        className={styles.form}
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <label>
          <span className={styles.muted}>Decision</span>
          <select
            className={styles.field}
            value={outcome}
            onChange={(e) => setOutcome(e.target.value as Outcome)}
          >
            <option value="dismiss">Dismiss</option>
            <option value="warn">Warn</option>
            <option value="remove_content">Remove content</option>
            <option value="restrict">Restrict</option>
            <option value="suspend">Suspend</option>
          </select>
        </label>
        {outcome === "restrict" ? (
          <label>
            <span className={styles.muted}>What to restrict</span>
            <select
              className={styles.field}
              value={scope}
              onChange={(e) => setScope(e.target.value as typeof scope)}
            >
              <option value="posting">Posting</option>
              <option value="messaging">Messaging</option>
              <option value="calls">Calls</option>
              <option value="invitations">Invitations</option>
            </select>
          </label>
        ) : null}
        {outcome === "restrict" || outcome === "suspend" ? (
          <label>
            <span className={styles.muted}>
              Days
              {outcome === "suspend" && role === "admin"
                ? " (admins may omit for indefinite via API)"
                : ""}
            </span>
            <input
              className={styles.field}
              type="number"
              min={1}
              max={outcome === "suspend" ? 365 : 90}
              value={days}
              onChange={(e) => setDays(Number(e.target.value))}
            />
          </label>
        ) : null}
        {needsReason ? (
          <label>
            <span className={styles.muted}>Reason shown to the person (5 to 300 characters)</span>
            <textarea
              className={styles.field}
              rows={3}
              maxLength={300}
              value={publicReason}
              onChange={(e) => setPublicReason(e.target.value)}
            />
          </label>
        ) : null}
        <label>
          <span className={styles.muted}>Private staff note (never shown to the person)</span>
          <textarea
            className={styles.field}
            rows={2}
            maxLength={1000}
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
        </label>
        {error ? (
          <p role="alert" className={styles.error}>
            {error}
          </p>
        ) : null}
        <Button type="submit" disabled={busy || (needsReason && publicReason.trim().length < 5)}>
          {busy ? "Saving…" : "Record decision"}
        </Button>
      </form>
    </div>
  );
}

function Appeals() {
  const [items, setItems] = useState<StaffAppealItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const load = useCallback(() => {
    staffApi.appeals().then(
      (r) => setItems(r.items),
      () => setError("Couldn't load appeals."),
    );
  }, []);
  useEffect(load, [load]);
  const decide = (id: string, decision: "uphold" | "overturn") =>
    staffApi
      .decide(id, decision, (notes[id] ?? "").trim())
      .then(load)
      .catch((e) =>
        setError(e instanceof IdentityError ? e.message : "Couldn't record the decision."),
      );
  if (error)
    return (
      <p role="alert" className={styles.error}>
        {error}
      </p>
    );
  if (!items) return <StatePanel kind="loading" title="Loading…" />;
  if (items.length === 0) return <StatePanel kind="empty" title="No open appeals" />;
  return (
    <ul className={styles.list}>
      {items.map((a) => (
        <li key={a.id} className={styles.card}>
          <strong>@{a.username}</strong>
          <span className={styles.muted}>
            Appealing a {label(a.action.kind)}: {a.action.reason}
          </span>
          <p>{a.message}</p>
          {a.action.actorIsYou ? (
            <p className={styles.muted}>
              You made the original decision, so another moderator must review this.
            </p>
          ) : (
            <>
              <label>
                <span className={styles.muted}>Note shown to the person (5 to 500 characters)</span>
                <textarea
                  className={styles.field}
                  rows={2}
                  maxLength={500}
                  value={notes[a.id] ?? ""}
                  onChange={(e) => setNotes((p) => ({ ...p, [a.id]: e.target.value }))}
                />
              </label>
              <div className={styles.row}>
                <Button
                  disabled={(notes[a.id] ?? "").trim().length < 5}
                  onClick={() => void decide(a.id, "overturn")}
                >
                  Overturn
                </Button>
                <Button
                  variant="secondary"
                  disabled={(notes[a.id] ?? "").trim().length < 5}
                  onClick={() => void decide(a.id, "uphold")}
                >
                  Uphold
                </Button>
              </div>
            </>
          )}
        </li>
      ))}
    </ul>
  );
}
