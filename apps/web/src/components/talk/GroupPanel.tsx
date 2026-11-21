"use client";

import { type ConversationDetail, GROUP_TITLE_MAX, MAX_GROUP_MEMBERS } from "@veya/shared";
import { useState } from "react";
import { IdentityError, mediaSrc } from "@/lib/identity-client";
import { talkApi } from "@/lib/talk-client";
import { Avatar } from "../Avatar";
import { Button } from "../Button";
import styles from "./talk.module.css";

/** Members, roles and invitations of a small private group. The API enforces every rule again. */
export function GroupPanel({
  conv,
  meUsername,
  onChanged,
}: {
  conv: ConversationDetail;
  meUsername: string;
  onChanged: () => void;
}) {
  const [title, setTitle] = useState(conv.title);
  const [who, setWho] = useState("");
  const [error, setError] = useState<string | null>(null);
  const canManage = conv.role === "owner" || conv.role === "admin";
  const run = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
      onChanged();
    } catch (e) {
      setError(e instanceof IdentityError ? e.message : "That didn't work. Try again.");
    }
  };
  return (
    <section className={styles.form} aria-label="Group">
      <strong>
        Group · {conv.members.length}/{MAX_GROUP_MEMBERS}
      </strong>
      {canManage ? (
        <form
          className={styles.row}
          onSubmit={(e) => {
            e.preventDefault();
            void run(() => talkApi.renameGroup(conv.id, title.trim()));
          }}
        >
          <input
            className={styles.input}
            aria-label="Group name"
            maxLength={GROUP_TITLE_MAX}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
          <Button
            type="submit"
            variant="secondary"
            disabled={!title.trim() || title.trim() === conv.title}
          >
            Rename
          </Button>
        </form>
      ) : null}
      <ul className={styles.list}>
        {conv.members.map((m) => {
          const isMe = m.person.username === meUsername;
          return (
            <li key={m.person.username} className={styles.row}>
              <Avatar name={m.person.displayName} src={mediaSrc(m.person.avatarUrl)} size="sm" />
              <span className={styles.grow}>
                {m.person.displayName} <span className={styles.muted}>@{m.person.username}</span>
              </span>
              <span className={styles.tag}>{m.status === "invited" ? "Invited" : m.role}</span>
              {conv.role === "owner" && !isMe && m.status === "active" ? (
                <Button
                  variant="ghost"
                  onClick={() =>
                    void run(() =>
                      talkApi.setRole(
                        conv.id,
                        m.person.username,
                        m.role === "admin" ? "member" : "admin",
                      ),
                    )
                  }
                >
                  {m.role === "admin" ? "Make member" : "Make admin"}
                </Button>
              ) : null}
              {canManage && !isMe && m.role === "member" ? (
                <Button
                  variant="ghost"
                  onClick={() => void run(() => talkApi.removeMember(conv.id, m.person.username))}
                >
                  Remove
                </Button>
              ) : null}
            </li>
          );
        })}
      </ul>
      {canManage ? (
        <form
          className={styles.row}
          onSubmit={(e) => {
            e.preventDefault();
            const u = who.trim().replace(/^@/, "");
            if (u)
              void run(async () => {
                await talkApi.addMember(conv.id, u);
                setWho("");
              });
          }}
        >
          <input
            className={styles.input}
            aria-label="Add someone by username"
            placeholder="Add by username"
            value={who}
            onChange={(e) => setWho(e.target.value)}
          />
          <Button type="submit" variant="secondary">
            Invite
          </Button>
        </form>
      ) : null}
      {error ? (
        <p className={styles.error} role="alert">
          {error}
        </p>
      ) : null}
      <p className={styles.muted}>
        New people only see messages from after they join. Invited people must accept first. Live
        group calls aren't available yet.
      </p>
    </section>
  );
}
