"use client";

import type { CallDto, ConversationSummary } from "@veya/shared";
import { GROUP_TITLE_MAX } from "@veya/shared";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { IdentityError, mediaSrc } from "@/lib/identity-client";
import { useRealtimeEvents } from "@/lib/realtime";
import { talkApi } from "@/lib/talk-client";
import { shortWhen } from "@/lib/talk-utils";
import { Avatar } from "../Avatar";
import { Button } from "../Button";
import identity from "../identity/identity.module.css";
import { RequireAuth } from "../identity/RequireAuth";
import { StatePanel } from "../StatePanel";
import { formatDuration } from "./CallPanel";
import styles from "./talk.module.css";

type Tab = "chats" | "archived" | "calls";

export function TalkPage() {
  return (
    <RequireAuth>
      {(me) =>
        me.emailVerified ? (
          <Inbox />
        ) : (
          <StatePanel
            kind="empty"
            title="Confirm your email to start talking"
            description="We sent you a link when you signed up. It keeps VEYA safer for everyone."
          />
        )
      }
    </RequireAuth>
  );
}

export const lastLine = (c: ConversationSummary): string => {
  const m = c.lastMessage;
  if (c.invited) return "Invitation to join";
  if (!m) return c.kind === "group" ? "No messages yet" : "Say hello";
  const who = m.fromMe ? "You: " : "";
  if (m.deleted) return `${who}Message deleted`;
  if (m.kind === "voice") return `${who}${m.voiceKind === "musical" ? "Musical" : "Voice"} message`;
  return `${who}${m.snippet ?? ""}`;
};

function Inbox() {
  const router = useRouter();
  const [tab, setTab] = useState<Tab>("chats");
  const [items, setItems] = useState<ConversationSummary[]>([]);
  const [calls, setCalls] = useState<CallDto[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [form, setForm] = useState<null | "chat" | "group">(null);
  const [name, setName] = useState("");
  const [title, setTitle] = useState("");
  const [people, setPeople] = useState("");
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    setState("loading");
    try {
      if (tab === "calls") {
        const r = await talkApi.calls();
        setCalls(r.calls);
        setNext(r.nextCursor);
      } else {
        const r = await talkApi.list(tab === "archived" ? "archived" : "active");
        setItems(r.conversations);
        setNext(r.nextCursor);
      }
      setState("ready");
    } catch {
      setState("error");
    }
  }, [tab]);
  useEffect(() => void load(), [load]);
  useRealtimeEvents((e) => {
    if (["message.new", "conversation.updated", "call.ended", "message.deleted"].includes(e.type))
      void load();
  });

  const more = async () => {
    if (!next) return;
    if (tab === "calls") {
      const r = await talkApi.calls(next);
      setCalls((c) => [...c, ...r.calls]);
      setNext(r.nextCursor);
    } else {
      const r = await talkApi.list(tab === "archived" ? "archived" : "active", next);
      setItems((c) => [...c, ...r.conversations]);
      setNext(r.nextCursor);
    }
  };
  const submit = async (fn: () => Promise<{ conversation: { id: string } }>) => {
    setErr(null);
    try {
      router.push(`/talk/${(await fn()).conversation.id}`);
    } catch (e) {
      setErr(e instanceof IdentityError ? e.message : "That didn't work. Try again.");
    }
  };

  return (
    <div className={styles.page}>
      <div className={styles.headerRow}>
        <h1>Messages</h1>
        <Button variant="secondary" onClick={() => setForm(form === "chat" ? null : "chat")}>
          New chat
        </Button>
        <Button variant="secondary" onClick={() => setForm(form === "group" ? null : "group")}>
          New group
        </Button>
      </div>
      {form === "chat" ? (
        <form
          className={styles.form}
          onSubmit={(e) => {
            e.preventDefault();
            void submit(() => talkApi.start(name.trim().replace(/^@/, "")));
          }}
        >
          <label>
            <span className={styles.muted}>Username</span>
            <input
              className={styles.input}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="their_username"
            />
          </label>
          <Button type="submit" disabled={!name.trim()}>
            Open chat
          </Button>
          <p className={styles.muted}>
            Prefer to meet someone new? <Link href="/meet">Discover people</Link>.
          </p>
        </form>
      ) : null}
      {form === "group" ? (
        <form
          className={styles.form}
          onSubmit={(e) => {
            e.preventDefault();
            void submit(() =>
              talkApi.createGroup(
                title.trim(),
                people
                  .split(/[\s,]+/)
                  .map((p) => p.replace(/^@/, ""))
                  .filter(Boolean),
              ),
            );
          }}
        >
          <label>
            <span className={styles.muted}>Group name</span>
            <input
              className={styles.input}
              maxLength={GROUP_TITLE_MAX}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          </label>
          <label>
            <span className={styles.muted}>Usernames, separated by spaces or commas (up to 9)</span>
            <input
              className={styles.input}
              value={people}
              onChange={(e) => setPeople(e.target.value)}
            />
          </label>
          <Button type="submit" disabled={!title.trim() || !people.trim()}>
            Create group
          </Button>
          <p className={styles.muted}>
            People you add get an invitation and choose whether to join.
          </p>
        </form>
      ) : null}
      {err ? (
        <p className={styles.error} role="alert">
          {err}
        </p>
      ) : null}

      <div className={styles.tabs} role="tablist">
        {(["chats", "archived", "calls"] as const).map((t) => (
          <button
            key={t}
            type="button"
            role="tab"
            aria-selected={tab === t}
            className={`${styles.tab} ${tab === t ? styles.tabOn : ""}`}
            onClick={() => setTab(t)}
          >
            {t === "chats" ? "Chats" : t === "archived" ? "Archived" : "Calls"}
          </button>
        ))}
      </div>

      {state === "loading" ? <StatePanel kind="loading" title="Loading…" compact /> : null}
      {state === "error" ? (
        <StatePanel
          kind="error"
          title="We couldn't load this"
          action={<Button onClick={() => void load()}>Try again</Button>}
        />
      ) : null}
      {state === "ready" && tab !== "calls" && items.length === 0 ? (
        <StatePanel
          kind="empty"
          title={tab === "archived" ? "Nothing archived" : "No conversations yet"}
          description={
            tab === "archived"
              ? undefined
              : "Find someone interesting and say hello. You don't have to post anything first."
          }
          action={tab === "archived" ? undefined : <Link href="/meet">Discover people</Link>}
        />
      ) : null}
      {state === "ready" && tab !== "calls" ? (
        <ul className={styles.list} aria-label="Conversations">
          {items.map((c) => (
            <li key={c.id}>
              <Link href={`/talk/${c.id}`} className={styles.item}>
                <Avatar name={c.title} src={mediaSrc(c.person?.avatarUrl)} />
                <span className={styles.grow}>
                  <div className={styles.title}>
                    {c.title}{" "}
                    {c.kind === "group" ? <span className={styles.tag}>Group</span> : null}{" "}
                    {c.muted ? <span className={styles.tag}>Muted</span> : null}
                  </div>
                  <div className={styles.snippet}>{lastLine(c)}</div>
                </span>
                <span className={styles.muted}>{shortWhen(c.lastActivityAt)}</span>
                {c.unread > 0 && !c.muted ? (
                  <span className={styles.unread}>
                    <span className={styles.sr}>{c.unread} unread</span>
                    <span aria-hidden="true">{c.unread}</span>
                  </span>
                ) : null}
              </Link>
            </li>
          ))}
        </ul>
      ) : null}
      {state === "ready" && tab === "calls" && calls.length === 0 ? (
        <StatePanel
          kind="empty"
          title="No calls yet"
          description="Once you've both exchanged messages, you can call from the conversation."
        />
      ) : null}
      {state === "ready" && tab === "calls" ? (
        <ul className={styles.list} aria-label="Call history">
          {calls.map((c) => (
            <li key={c.id}>
              <Link href={`/talk/${c.conversationId}`} className={styles.item}>
                <Avatar name={c.person.displayName} src={mediaSrc(c.person.avatarUrl)} />
                <span className={styles.grow}>
                  <div className={styles.title}>{c.person.displayName}</div>
                  <div className={c.missed ? styles.error : styles.snippet}>{callLine(c)}</div>
                </span>
                <span className={styles.muted}>{shortWhen(c.createdAt)}</span>
              </Link>
            </li>
          ))}
        </ul>
      ) : null}
      {next && state === "ready" ? (
        <Button variant="secondary" onClick={() => void more()}>
          Show more
        </Button>
      ) : null}
      <p className={identity.hint ?? styles.muted}>
        Messages are private to the people in the conversation. They're protected in transit and at
        our servers, but not end-to-end encrypted.
      </p>
    </div>
  );
}

export function callLine(c: CallDto): string {
  const dir = c.direction === "incoming" ? "Incoming" : "Outgoing";
  if (c.status !== "ended")
    return c.status === "ringing" ? `${dir} · ringing` : `${dir} · in progress`;
  if (c.missed) return `Missed call`;
  switch (c.endReason) {
    case "completed":
      return `${dir} · ${c.durationSeconds ? formatDuration(c.durationSeconds) : "not connected"}`;
    case "declined":
      return `${dir} · declined`;
    case "cancelled":
      return `${dir} · cancelled`;
    case "busy":
      return `${dir} · busy`;
    case "missed":
      return `${dir} · no answer`;
    case "network":
      return `${dir} · dropped${c.durationSeconds ? ` after ${formatDuration(c.durationSeconds)}` : ""}`;
    default:
      return `${dir} · failed`;
  }
}
