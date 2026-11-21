"use client";

import type { ConversationDetail, MessageDto } from "@veya/shared";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { useAuth } from "@/lib/auth";
import { useCall } from "@/lib/call";
import { IdentityError, mediaSrc } from "@/lib/identity-client";
import { useRealtime, useRealtimeEvents } from "@/lib/realtime";
import { newClientId, talkApi } from "@/lib/talk-client";
import {
  dayKey,
  dayLabel,
  markDeleted,
  markReadUpTo,
  mergeMessages,
  type PendingMessage,
  timeLabel,
} from "@/lib/talk-utils";
import { Avatar } from "../Avatar";
import { Button } from "../Button";
import identity from "../identity/identity.module.css";
import { RequireAuth } from "../identity/RequireAuth";
import { StatePanel } from "../StatePanel";
import { Composer } from "./Composer";
import { GroupPanel } from "./GroupPanel";
import { ReportDialog } from "./ReportDialog";
import styles from "./talk.module.css";
import { VoiceBubble } from "./VoiceBubble";

export function ThreadPage() {
  return (
    <RequireAuth>
      {(me) =>
        me.emailVerified ? (
          <Thread meUsername={me.profile.username} />
        ) : (
          <StatePanel
            kind="empty"
            title="Confirm your email to send messages"
            description="We sent you a link when you signed up."
          />
        )
      }
    </RequireAuth>
  );
}

type Panel = null | "group" | "report" | { report: "message"; id: string; username: string };

function Thread({ meUsername }: { meUsername: string }) {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { me } = useAuth();
  void me;
  const call = useCall();
  const rt = useRealtime();
  const [conv, setConv] = useState<ConversationDetail | null>(null);
  const [msgs, setMsgs] = useState<MessageDto[]>([]);
  const [pending, setPending] = useState<PendingMessage[]>([]);
  const [more, setMore] = useState(false);
  const [state, setState] = useState<"loading" | "ready" | "missing" | "error">("loading");
  const [panel, setPanel] = useState<Panel>(null);
  const [note, setNote] = useState<string | null>(null);
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const lastSeq = useRef(0);
  lastSeq.current = msgs.at(-1)?.seq ?? 0;

  const loadDetail = useCallback(async () => {
    try {
      setConv((await talkApi.detail(id)).conversation);
    } catch (e) {
      if (e instanceof IdentityError && e.status === 404) setState("missing");
    }
  }, [id]);

  const load = useCallback(async () => {
    setState("loading");
    try {
      const [d, h] = await Promise.all([talkApi.detail(id), talkApi.messages(id)]);
      setConv(d.conversation);
      setMsgs(h.messages);
      setMore(h.hasMore);
      setState("ready");
    } catch (e) {
      setState(e instanceof IdentityError && e.status === 404 ? "missing" : "error");
    }
  }, [id]);
  useEffect(() => void load(), [load]);

  // Catch up after the realtime connection came back.
  const prev = useRef(rt.status);
  useEffect(() => {
    const was = prev.current;
    prev.current = rt.status;
    if (rt.status === "open" && was !== "open" && state === "ready")
      void talkApi
        .messages(id, { after: lastSeq.current })
        .then((h) => setMsgs((m) => mergeMessages(m, h.messages)))
        .catch(() => undefined);
  }, [rt.status, id, state]);

  useRealtimeEvents((e) => {
    if (e.type === "message.new" && e.message.conversationId === id) {
      setMsgs((m) => mergeMessages(m, [e.message]));
      setPending((p) => p.filter((x) => x.clientId !== e.message.clientId));
    } else if (e.type === "message.deleted" && e.conversationId === id)
      setMsgs((m) => markDeleted(m, e.messageId, e.by));
    else if (e.type === "conversation.read" && e.conversationId === id)
      setMsgs((m) => markReadUpTo(m, e.upToSeq));
    else if (e.type === "conversation.updated" && e.conversationId === id) void loadDetail();
  });

  // Mark as read while the thread is open and visible.
  const newest = msgs.at(-1)?.seq ?? 0;
  useEffect(() => {
    if (state !== "ready" || !conv || conv.invited || newest === 0) return;
    if (document.visibilityState !== "visible") return;
    void talkApi.markRead(id).catch(() => undefined);
  }, [newest, state, conv, id]);
  const count = msgs.length + pending.length;
  useEffect(() => {
    if (count >= 0) bottom.current?.scrollIntoView?.({ block: "end" });
  }, [count]);

  const send = useCallback(
    async (p: PendingMessage) => {
      setPending((list) => [
        ...list.filter((x) => x.clientId !== p.clientId),
        { ...p, status: "sending" },
      ]);
      try {
        const r = p.blob
          ? await talkApi.sendVoice(id, p.blob, p.clientId)
          : p.savedId
            ? await talkApi.sendSaved(id, p.savedId, p.clientId)
            : await talkApi.sendText(id, p.body ?? "", p.clientId);
        setMsgs((m) => mergeMessages(m, [r.message]));
        setPending((list) => list.filter((x) => x.clientId !== p.clientId));
      } catch (e) {
        const fatal =
          e instanceof IdentityError &&
          e.kind === "api" &&
          e.status !== 429 &&
          (e.status ?? 500) < 500;
        setPending((list) =>
          list.map((x) =>
            x.clientId === p.clientId
              ? {
                  ...x,
                  status: "failed",
                  error: e instanceof IdentityError ? e.message : "Couldn't send.",
                }
              : x,
          ),
        );
        if (fatal) void loadDetail();
      }
    },
    [id, loadDetail],
  );
  const now = () => new Date().toISOString();

  const act = async (fn: () => Promise<unknown>, after?: () => void) => {
    setNote(null);
    try {
      await fn();
      after?.();
    } catch (e) {
      setNote(e instanceof IdentityError ? e.message : "That didn't work. Try again.");
    }
  };

  if (state === "loading") return <StatePanel kind="loading" title="Opening conversation…" />;
  if (state === "missing")
    return (
      <StatePanel
        kind="empty"
        title="This conversation isn't available"
        description="It may have been removed, or you no longer have access."
        action={<Link href="/talk">Back to messages</Link>}
      />
    );
  if (state === "error" || !conv)
    return (
      <StatePanel
        kind="error"
        title="We couldn't open this conversation"
        action={<Button onClick={() => void load()}>Try again</Button>}
      />
    );

  const lastMineRead = [...msgs].reverse().find((m) => m.mine);
  const group = conv.kind === "group";

  if (conv.invited)
    return (
      <div className={identity.stack}>
        <StatePanel
          kind="empty"
          title={`Join "${conv.title}"?`}
          description={
            conv.invitedBy
              ? `${conv.invitedBy.displayName} invited you to this group. You'll only see messages from after you join.`
              : "You've been invited to this group."
          }
          action={
            <div className={styles.row}>
              <Button
                onClick={() =>
                  void act(
                    () => talkApi.respond(id, true),
                    () => void load(),
                  )
                }
              >
                Join
              </Button>
              <Button
                variant="secondary"
                onClick={() =>
                  void act(
                    () => talkApi.respond(id, false),
                    () => router.push("/talk"),
                  )
                }
              >
                Decline
              </Button>
            </div>
          }
        />
        {note ? <p className={styles.error}>{note}</p> : null}
      </div>
    );

  let lastDay = "";
  return (
    <div className={styles.thread}>
      <header className={styles.head}>
        <Link href="/talk" aria-label="Back to messages">
          ←
        </Link>
        {conv.person ? (
          <Avatar name={conv.person.displayName} src={mediaSrc(conv.person.avatarUrl)} />
        ) : null}
        <div className={styles.grow}>
          <div className={styles.title}>{conv.title}</div>
          <div className={styles.muted}>
            {group ? `${conv.memberCount} people` : conv.person ? `@${conv.person.username}` : ""}
          </div>
        </div>
        {!group ? (
          <Button
            variant="secondary"
            disabled={!conv.canCall || !["idle", "ended"].includes(call.state.phase)}
            title={conv.canCall ? "Start a voice call" : "You can call once they've replied"}
            onClick={() => void call.start(conv.id)}
            data-testid="start-call"
          >
            Call
          </Button>
        ) : null}
      </header>

      <div className={styles.menu}>
        <Button
          variant="ghost"
          onClick={() =>
            void act(
              () => talkApi.settings(id, { muted: !conv.muted }),
              () => void loadDetail(),
            )
          }
        >
          {conv.muted ? "Unmute" : "Mute"}
        </Button>
        <Button
          variant="ghost"
          onClick={() =>
            void act(
              () => talkApi.settings(id, { archived: !conv.archived }),
              () => void loadDetail(),
            )
          }
        >
          {conv.archived ? "Unarchive" : "Archive"}
        </Button>
        <Button
          variant="ghost"
          onClick={() =>
            void act(
              () => talkApi.clear(id),
              () => setMsgs([]),
            )
          }
        >
          Clear for me
        </Button>
        {group ? (
          <>
            <Button variant="ghost" onClick={() => setPanel(panel === "group" ? null : "group")}>
              Members
            </Button>
            <Button
              variant="ghost"
              onClick={() =>
                void act(
                  () => talkApi.leave(id),
                  () => router.push("/talk"),
                )
              }
            >
              Leave group
            </Button>
          </>
        ) : null}
        <Button variant="ghost" onClick={() => setPanel("report")}>
          Report
        </Button>
        {conv.person ? (
          <Button
            variant="ghost"
            onClick={() => {
              if (
                window.confirm(
                  `Block @${conv.person?.username}? You won't be able to message each other.`,
                )
              )
                void act(
                  () => talkApi.block(conv.person?.username ?? ""),
                  () => router.push("/talk"),
                );
            }}
          >
            Block
          </Button>
        ) : null}
      </div>
      {note ? (
        <p className={styles.error} role="alert">
          {note}
        </p>
      ) : null}
      {panel === "group" ? (
        <GroupPanel conv={conv} meUsername={meUsername} onChanged={() => void loadDetail()} />
      ) : null}
      {panel === "report" ? (
        <ReportDialog
          target="conversation"
          id={id}
          {...(conv.person ? { username: conv.person.username } : {})}
          onClose={() => setPanel(null)}
        />
      ) : null}
      {typeof panel === "object" && panel ? (
        <ReportDialog
          target="message"
          id={panel.id}
          username={panel.username}
          onClose={() => setPanel(null)}
        />
      ) : null}

      <div className={styles.log} role="log" aria-live="polite" aria-label="Messages">
        {more ? (
          <Button
            variant="ghost"
            onClick={() =>
              void talkApi.messages(id, { before: msgs[0]?.seq ?? 0 }).then((h) => {
                setMsgs((m) => mergeMessages(m, h.messages));
                setMore(h.hasMore);
              })
            }
          >
            Load earlier messages
          </Button>
        ) : null}
        {msgs.length === 0 && pending.length === 0 ? (
          <StatePanel
            compact
            kind="empty"
            title="No messages yet"
            description="Say hello, or send a voice message."
          />
        ) : null}
        {msgs.map((m) => {
          const key = dayKey(m.createdAt);
          const sep = key !== lastDay;
          lastDay = key;
          return (
            <div key={m.id} style={{ display: "contents" }}>
              {sep ? <div className={styles.day}>{dayLabel(m.createdAt)}</div> : null}
              <div
                className={`${styles.bubble} ${m.mine ? styles.mine : ""} ${m.deleted ? styles.deleted : ""}`}
                data-testid="message"
              >
                {group && !m.mine ? <div className={styles.who}>{m.sender.displayName}</div> : null}
                {m.deleted ? (
                  <span>
                    {m.deleted.by === "admin"
                      ? "Removed by a group admin"
                      : m.mine
                        ? "You deleted this message"
                        : "This message was deleted"}
                  </span>
                ) : m.voice ? (
                  <VoiceBubble voice={m.voice} />
                ) : (
                  m.body
                )}
                <div className={styles.meta}>
                  <span>{timeLabel(m.createdAt)}</span>
                  {m.mine && m === lastMineRead && m.read !== null && !m.deleted ? (
                    <span>{m.read ? "Read" : "Sent"}</span>
                  ) : null}
                  <button
                    type="button"
                    className={styles.tab}
                    aria-label="Message options"
                    aria-expanded={menuFor === m.id}
                    onClick={() => setMenuFor(menuFor === m.id ? null : m.id)}
                  >
                    ⋯
                  </button>
                </div>
                {menuFor === m.id ? (
                  <div className={styles.menu}>
                    <Button
                      variant="ghost"
                      onClick={() =>
                        void act(
                          () => talkApi.deleteMessage(m.id, "me"),
                          () => {
                            setMsgs((l) => l.filter((x) => x.id !== m.id));
                            setMenuFor(null);
                          },
                        )
                      }
                    >
                      Delete for me
                    </Button>
                    {(m.mine || conv.role !== "member") && !m.deleted ? (
                      <Button
                        variant="ghost"
                        onClick={() =>
                          void act(
                            () => talkApi.deleteMessage(m.id, "everyone"),
                            () => setMenuFor(null),
                          )
                        }
                      >
                        Delete for everyone
                      </Button>
                    ) : null}
                    {!m.mine ? (
                      <Button
                        variant="ghost"
                        onClick={() => {
                          setPanel({ report: "message", id: m.id, username: m.sender.username });
                          setMenuFor(null);
                        }}
                      >
                        Report
                      </Button>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </div>
          );
        })}
        {pending.map((p) => (
          <div
            key={p.clientId}
            className={`${styles.bubble} ${styles.mine}`}
            data-testid="pending-message"
          >
            {p.kind === "voice" ? "Voice message" : p.body}
            <div className={styles.meta}>
              {p.status === "sending" ? (
                <span>Sending…</span>
              ) : (
                <>
                  <span role="alert">{p.error ?? "Not sent"}</span>
                  <button type="button" className={styles.tab} onClick={() => void send(p)}>
                    Retry
                  </button>
                  <button
                    type="button"
                    className={styles.tab}
                    onClick={() => setPending((l) => l.filter((x) => x.clientId !== p.clientId))}
                  >
                    Remove
                  </button>
                </>
              )}
            </div>
          </div>
        ))}
        <div ref={bottom} />
      </div>

      <Composer
        onText={(body) =>
          void send({
            clientId: newClientId(),
            kind: "text",
            body,
            status: "sending",
            createdAt: now(),
          })
        }
        onVoice={(blob) =>
          void send({
            clientId: newClientId(),
            kind: "voice",
            blob,
            status: "sending",
            createdAt: now(),
          })
        }
        onSaved={(savedId) =>
          void send({
            clientId: newClientId(),
            kind: "voice",
            savedId,
            status: "sending",
            createdAt: now(),
          })
        }
      />
    </div>
  );
}
