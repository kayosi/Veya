"use client";

import {
  BIO_MAX,
  type InterestDto,
  MAX_INTERESTS,
  MAX_LANGUAGES,
  type MeDto,
  OPEN_TO,
} from "@veya/shared";
import { type FormEvent, useEffect, useState } from "react";
import { IdentityError, idApi, type ProfilePatch } from "@/lib/identity-client";
import { COUNTRY_CODES, countryName, LANGUAGES, OPEN_TO_LABELS } from "@/lib/reference-data";
import { Button } from "../Button";
import { Chip } from "../Chip";
import { TextField } from "../TextField";
import { SelectField, TextAreaField } from "./Fields";
import styles from "./identity.module.css";

const toggle = <T,>(list: T[], v: T, max: number): T[] =>
  list.includes(v) ? list.filter((x) => x !== v) : list.length >= max ? list : [...list, v];

/** section: basics = name + bio; about = language, interests, openness, country; all = everything. */
export function ProfileFields({
  me,
  section,
  submitLabel = "Save",
  onSaved,
  onSkip,
}: {
  me: MeDto;
  section: "basics" | "about" | "all";
  submitLabel?: string;
  onSaved: (m: MeDto) => void;
  onSkip?: () => void;
}) {
  const p = me.profile;
  const [displayName, setDisplayName] = useState(p.displayName);
  const [bio, setBio] = useState(p.bio ?? "");
  const [primary, setPrimary] = useState(p.primaryLanguage ?? "");
  const [languages, setLanguages] = useState(p.languages);
  const [interests, setInterests] = useState(p.interests);
  const [openTo, setOpenTo] = useState(p.openTo);
  const [country, setCountry] = useState(p.countryCode ?? "");
  const [catalog, setCatalog] = useState<InterestDto[]>([]);
  const [busy, setBusy] = useState(false);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const showBasics = section !== "about";
  const showAbout = section !== "basics";
  useEffect(() => {
    if (showAbout)
      idApi
        .interests()
        .then((r) => setCatalog(r.items))
        .catch(() => undefined);
  }, [showAbout]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSaved(false);
    const patch: ProfilePatch = {};
    if (showBasics) {
      patch.displayName = displayName;
      patch.bio = bio.trim() === "" ? null : bio;
    }
    if (showAbout) {
      if (primary) patch.primaryLanguage = primary;
      patch.languages = [...new Set(primary ? [primary, ...languages] : languages)].slice(
        0,
        MAX_LANGUAGES,
      );
      patch.interests = interests;
      patch.openTo = openTo;
      patch.countryCode = country || null;
      if (!patch.timeZone)
        patch.timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || null; // stored for scheduling only; never shown
    }
    setBusy(true);
    try {
      const { user } = await idApi.updateProfile(patch);
      onSaved(user);
      setSaved(true);
      setFields({});
    } catch (err) {
      if (err instanceof IdentityError && Object.keys(err.fields).length) setFields(err.fields);
      else setError(err instanceof IdentityError ? err.message : "We couldn't save that.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className={styles.form} onSubmit={submit} noValidate>
      {error ? (
        <div className={styles.formError} role="alert">
          {error}
        </div>
      ) : null}
      {showBasics ? (
        <>
          <TextField
            label="Display name"
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            maxLength={60}
            error={fields.displayName}
          />
          <TextAreaField
            label="About you"
            hint={`${bio.length}/${BIO_MAX}. A line or two helps people start a conversation.`}
            value={bio}
            onChange={(e) => setBio(e.target.value)}
            maxLength={BIO_MAX}
            error={fields.bio}
          />
        </>
      ) : null}
      {showAbout ? (
        <>
          <SelectField
            label="Preferred language"
            hint="The language you'd most like to talk in."
            value={primary}
            onChange={(e) => setPrimary(e.target.value)}
            error={fields.primaryLanguage}
          >
            <option value="">Choose…</option>
            {LANGUAGES.map((l) => (
              <option key={l.code} value={l.code}>
                {l.name}
              </option>
            ))}
          </SelectField>
          <fieldset className={styles.stack} style={{ border: 0, padding: 0, margin: 0 }}>
            <legend>
              Other languages you speak{" "}
              <span className={styles.muted}>(up to {MAX_LANGUAGES})</span>
            </legend>
            <div className={styles.chips}>
              {LANGUAGES.filter((l) => l.code !== primary).map((l) => (
                <Chip
                  key={l.code}
                  tone="connection"
                  selected={languages.includes(l.code)}
                  onToggle={() => setLanguages(toggle(languages, l.code, MAX_LANGUAGES))}
                >
                  {l.name}
                </Chip>
              ))}
            </div>
          </fieldset>
          <fieldset className={styles.stack} style={{ border: 0, padding: 0, margin: 0 }}>
            <legend>
              Interests <span className={styles.muted}>(up to {MAX_INTERESTS})</span>
            </legend>
            <div className={styles.chips}>
              {catalog.map((i) => (
                <Chip
                  key={i.slug}
                  tone="expressive"
                  selected={interests.includes(i.slug)}
                  onToggle={() => setInterests(toggle(interests, i.slug, MAX_INTERESTS))}
                >
                  {i.label}
                </Chip>
              ))}
            </div>
          </fieldset>
          <fieldset className={styles.stack} style={{ border: 0, padding: 0, margin: 0 }}>
            <legend>
              What are you open to? <span className={styles.muted}>(optional)</span>
            </legend>
            <div className={styles.chips}>
              {OPEN_TO.map((o) => (
                <Chip
                  key={o}
                  tone="connection"
                  selected={openTo.includes(o)}
                  onToggle={() => setOpenTo(toggle(openTo, o, OPEN_TO.length))}
                >
                  {OPEN_TO_LABELS[o] ?? o}
                </Chip>
              ))}
            </div>
          </fieldset>
          <SelectField
            label="Country (optional)"
            hint="Only the country, never a precise location. It's hidden unless you choose to share it in Privacy."
            value={country}
            onChange={(e) => setCountry(e.target.value)}
            error={fields.countryCode}
          >
            <option value="">Prefer not to say</option>
            {[...COUNTRY_CODES]
              .sort((a, b) => countryName(a).localeCompare(countryName(b)))
              .map((c) => (
                <option key={c} value={c}>
                  {countryName(c)}
                </option>
              ))}
          </SelectField>
        </>
      ) : null}
      <div className={styles.actions}>
        <Button type="submit" loading={busy}>
          {submitLabel}
        </Button>
        {onSkip ? (
          <Button variant="ghost" onClick={onSkip}>
            Skip for now
          </Button>
        ) : null}
        {saved ? (
          <span role="status" className={styles.muted}>
            Saved ✓
          </span>
        ) : null}
      </div>
    </form>
  );
}
