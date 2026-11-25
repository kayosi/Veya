"use client";

import { MAX_RULES, MAX_TOPICS } from "@veya/shared";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { communityApi } from "@/lib/community-client";
import { IdentityError } from "@/lib/identity-client";
import { Button } from "../Button";
import { RequireAuth } from "../identity/RequireAuth";
import { StatePanel } from "../StatePanel";
import { TextField } from "../TextField";
import styles from "./community.module.css";

/** Starters for conversation spaces. They only prefill the form; nothing is created until you submit. */
export const SPACE_STARTERS = [
  { name: "Philosophy", topic: "philosophy", about: "Big questions, slow conversations." },
  { name: "Music", topic: "music", about: "Share what you're listening to and making." },
  {
    name: "Culture",
    topic: "culture",
    about: "Customs, food, film and everyday life around the world.",
  },
  { name: "Technology", topic: "technology", about: "Tools, ideas and what they mean for people." },
  {
    name: "Language exchange",
    topic: "languages",
    about: "Practise a language by talking, not typing.",
  },
  {
    name: "Everyday conversations",
    topic: "everyday",
    about: "Ordinary days, small talk, good company.",
  },
] as const;

export const slugify = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);

export function CreateCommunity() {
  return (
    <RequireAuth>
      {(me) =>
        me.emailVerified ? (
          <Form />
        ) : (
          <StatePanel
            kind="empty"
            title="Confirm your email to create a community"
            description="We sent you a link when you signed up."
          />
        )
      }
    </RequireAuth>
  );
}

function Form() {
  const router = useRouter();
  const [kind, setKind] = useState<"community" | "space">("space");
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [slugTouched, setSlugTouched] = useState(false);
  const [description, setDescription] = useState("");
  const [access, setAccess] = useState<"public" | "private">("public");
  const [topics, setTopics] = useState("");
  const [rules, setRules] = useState<{ title: string; body: string }[]>([
    { title: "Be kind", body: "Talk to people the way you would face to face." },
  ]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const setNameAndSlug = (v: string) => {
    setName(v);
    if (!slugTouched) setSlug(slugify(v));
  };
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const list = topics
        .split(/[\s,]+/)
        .map((t) => t.replace(/^#/, "").toLowerCase())
        .filter(Boolean);
      const { community } = await communityApi.create({
        slug,
        name: name.trim(),
        description: description.trim(),
        access,
        kind,
        topics: list,
        rules: rules
          .filter((r) => r.title.trim())
          .map((r) => ({ title: r.title.trim(), body: r.body.trim() })),
      });
      router.push(`/c/${community.slug}`);
    } catch (e) {
      setError(
        e instanceof IdentityError ? e.message : "We couldn't create that. Please try again.",
      );
      setBusy(false);
    }
  };

  return (
    <div className={styles.page}>
      <h1>Create a community</h1>
      <div className={styles.tabs} role="toolbar" aria-label="Type">
        {(["space", "community"] as const).map((k) => (
          <button
            key={k}
            type="button"
            aria-pressed={kind === k}
            className={`${styles.tab} ${kind === k ? styles.tabOn : ""}`}
            onClick={() => setKind(k)}
          >
            {k === "space" ? "Conversation space (up to 100)" : "Community (up to 2000)"}
          </button>
        ))}
      </div>
      <fieldset className={styles.form} style={{ border: 0, padding: 0 }}>
        <legend className={styles.muted}>Start from an idea</legend>
        <div className={styles.row}>
          {SPACE_STARTERS.map((s) => (
            <button
              key={s.name}
              type="button"
              className={styles.tab}
              onClick={() => {
                setNameAndSlug(s.name);
                setDescription(s.about);
                setTopics(s.topic);
              }}
            >
              {s.name}
            </button>
          ))}
        </div>
      </fieldset>
      <form
        className={styles.form}
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <TextField
          label="Name"
          value={name}
          maxLength={60}
          onChange={(e) => setNameAndSlug(e.target.value)}
          disabled={busy}
        />
        <TextField
          label="Web address"
          hint={`veya.app/c/${slug || "your-name"}`}
          value={slug}
          maxLength={40}
          onChange={(e) => {
            setSlugTouched(true);
            setSlug(e.target.value.toLowerCase());
          }}
          disabled={busy}
        />
        <label>
          <span className={styles.muted}>What is it about?</span>
          <textarea
            className={styles.field}
            rows={3}
            maxLength={500}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            disabled={busy}
          />
        </label>
        <TextField
          label="Topics"
          hint={`Up to ${MAX_TOPICS}, separated by spaces or commas`}
          value={topics}
          onChange={(e) => setTopics(e.target.value)}
          disabled={busy}
        />
        <label>
          <span className={styles.muted}>Who can join</span>
          <select
            className={styles.field}
            value={access}
            onChange={(e) => setAccess(e.target.value as "public" | "private")}
            disabled={busy}
          >
            <option value="public">Public: anyone can join and read</option>
            <option value="private">Private: people ask to join, only members can read</option>
          </select>
        </label>
        <fieldset className={styles.form} style={{ border: 0, padding: 0 }}>
          <legend className={styles.muted}>Rules (up to {MAX_RULES})</legend>
          {rules.map((r, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: rules have no id until saved
            <div key={i} className={styles.form}>
              <TextField
                label={`Rule ${i + 1}`}
                value={r.title}
                maxLength={60}
                onChange={(e) =>
                  setRules((l) => l.map((x, j) => (j === i ? { ...x, title: e.target.value } : x)))
                }
                disabled={busy}
              />
              <TextField
                label={`Rule ${i + 1} details (optional)`}
                value={r.body}
                maxLength={300}
                onChange={(e) =>
                  setRules((l) => l.map((x, j) => (j === i ? { ...x, body: e.target.value } : x)))
                }
                disabled={busy}
              />
              <Button
                variant="ghost"
                onClick={() => setRules((l) => l.filter((_, j) => j !== i))}
                disabled={busy}
              >
                Remove rule {i + 1}
              </Button>
            </div>
          ))}
          {rules.length < MAX_RULES ? (
            <Button
              variant="secondary"
              onClick={() => setRules((l) => [...l, { title: "", body: "" }])}
              disabled={busy}
            >
              Add a rule
            </Button>
          ) : null}
        </fieldset>
        {error ? (
          <p className={styles.error} role="alert">
            {error}
          </p>
        ) : null}
        <Button type="submit" disabled={busy || name.trim().length < 3 || slug.length < 3}>
          {busy ? "Creating…" : "Create"}
        </Button>
      </form>
    </div>
  );
}
