"use client";

import type { InterestDto, InvitationBox, InvitationDto } from "@veya/shared";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { IdentityError, idApi, mediaSrc } from "@/lib/identity-client";
import { Avatar } from "../Avatar";
import { Button } from "../Button";
import { StatePanel } from "../StatePanel";
import styles from "./meet.module.css";

const BOXES: { id: InvitationBox; label: string }[] = [
  { id: "received", label: "Received" },
  { id: "sent", label: "Sent" },
  { id: "accepted", label: "Accepted" },
];

const EMPTY: Record<InvitationBox, { title: string; text: string }> = {
  received: {
    title: "No invitations waiting",
    text: "When someone says hello, it shows up here. You're always free to say “not now”.",
  },
  sent: {
    title: "No invitations out",
    text: "Find someone interesting in Discover and say hello.",
  },
  accepted: {
    title: "No accepted invitations yet",
    text: "People who accept your hello, or whose hello you accept, appear here.",
  },
};

export function InvitationsInbox({
  catalog,
  onCount,
}: {
  catalog: InterestDto[];
  onCount: (n: number) => void;
}) {
  const [box, setBox] = useState<InvitationBox>("received");
  const [items, setItems] = useState<InvitationDto[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const topicLabel = (s: string | null) =>
    s ? (catalog.find((c) => c.slug === s)?.label ?? s) : null;

  const load = useCallback(
    async (b: InvitationBox) => {
      setItems(null);
      setError(null);
      try {
        const page = await idApi.invitations(b);
        setItems(page.items);
        setNext(page.nextCursor);
        if (b === "received") onCount(page.items.length + (page.nextCursor ? 1 : 0));
      } catch (e) {
        setError(e instanceof IdentityError ? e.message : "We couldn't load invitations.");
      }
    },
    [onCount],
  );

  useEffect(() => {
    void load(box);
  }, [box, load]);

  async function more() {
    if (!next) return;
    try {
      const page = await idApi.invitations(box, next);
      setItems((cur) => [...(cur ?? []), ...page.items]);
      setNext(page.nextCursor);
    } catch {
      setError("Couldn't load more.");
    }
  }

  async function answer(inv: InvitationDto, action: "accept" | "decline" | "cancel") {
    setBusyId(inv.id);
    setError(null);
    try {
      await idApi.answerInvitation(inv.id, action);
      setItems((cur) => (cur ?? []).filter((x) => x.id !== inv.id));
      if (box === "received") onCount(Math.max(0, (items?.length ?? 1) - 1));
    } catch (e) {
      setError(e instanceof IdentityError ? e.message : "That didn't work. Please try again.");
      void load(box);
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className={styles.page}>
      <div className={styles.tabs} role="tablist" aria-label="Invitation folders">
        {BOXES.map((b) => (
          <button
            key={b.id}
            type="button"
            role="tab"
            aria-selected={box === b.id}
            className={`${styles.tab} ${box === b.id ? styles.tabOn : ""}`}
            onClick={() => setBox(b.id)}
          >
            {b.label}
          </button>
        ))}
      </div>
      {error ? (
        <p className={styles.error} role="alert">
          {error}
        </p>
      ) : null}
      {items === null && !error ? <StatePanel kind="loading" title="Loading…" compact /> : null}
      {items && items.length === 0 ? (
        <StatePanel kind="empty" title={EMPTY[box].title} description={EMPTY[box].text} />
      ) : null}
      {items && items.length > 0 ? (
        <ul className={styles.list}>
          {items.map((inv) => (
            <li key={inv.id} className={styles.item}>
              <div className={styles.top}>
                <Avatar
                  name={inv.person.displayName}
                  src={mediaSrc(inv.person.avatarUrl)}
                  size="md"
                />
                <div>
                  <p className={styles.name}>
                    <Link href={`/u/${inv.person.username}`}>{inv.person.displayName}</Link>
                  </p>
                  <p className={styles.sub}>
                    @{inv.person.username}
                    {inv.topic ? ` · about ${topicLabel(inv.topic)}` : ""}
                  </p>
                </div>
              </div>
              {inv.note ? <p className={styles.note}>{inv.note}</p> : null}
              {inv.contextPostId ? (
                <p className={styles.note}>
                  About <Link href={`/p/${inv.contextPostId}`}>a post you shared</Link>
                </p>
              ) : null}
              {box === "received" ? (
                <div className={styles.actions}>
                  <Button loading={busyId === inv.id} onClick={() => answer(inv, "accept")}>
                    Accept
                  </Button>
                  <Button
                    variant="ghost"
                    disabled={busyId === inv.id}
                    onClick={() => answer(inv, "decline")}
                  >
                    Not now
                  </Button>
                  <span className={styles.fine}>
                    Expires {new Date(inv.expiresAt).toLocaleDateString()}
                  </span>
                </div>
              ) : null}
              {box === "sent" ? (
                <div className={styles.actions}>
                  <Button
                    variant="secondary"
                    loading={busyId === inv.id}
                    onClick={() => answer(inv, "cancel")}
                  >
                    Cancel invitation
                  </Button>
                  <span className={styles.fine}>
                    Waiting for a reply · expires {new Date(inv.expiresAt).toLocaleDateString()}
                  </span>
                </div>
              ) : null}
              {box === "accepted" ? (
                <p className={styles.fine}>
                  Connected
                  {inv.respondedAt ? ` on ${new Date(inv.respondedAt).toLocaleDateString()}` : ""}.
                  <Link href={`/talk/open?u=${inv.person.username}`}>Open the conversation</Link>
                </p>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {next ? (
        <div>
          <Button variant="secondary" onClick={more}>
            Show more
          </Button>
        </div>
      ) : null}
    </div>
  );
}
