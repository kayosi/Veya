"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useAuth } from "@/lib/auth";
import { IdentityError, idApi } from "@/lib/identity-client";
import { Button } from "../Button";
import { AuthCard } from "./AuthCard";
import styles from "./identity.module.css";
import { PhotoField } from "./PhotoField";
import { PreferencesForm } from "./PreferencesForm";
import { ProfileFields } from "./ProfileFields";
import { RequireAuth } from "./RequireAuth";
import { VoiceIntroField } from "./VoiceIntroField";

const STEPS = ["You", "Language & interests", "Voice", "Privacy"] as const;

export function Onboarding() {
  return <RequireAuth>{() => <Steps />}</RequireAuth>;
}

function Steps() {
  const { me, setMe, refresh } = useAuth();
  const router = useRouter();
  const [step, setStep] = useState(0);
  const [finishing, setFinishing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!me) return null;

  const next = () => setStep((s) => Math.min(STEPS.length - 1, s + 1));
  async function finish() {
    setFinishing(true);
    setError(null);
    try {
      const { user } = await idApi.completeOnboarding();
      setMe(user);
      router.replace(`/u/${user.profile.username}`);
    } catch (e) {
      if (e instanceof IdentityError && e.code === "EMAIL_NOT_VERIFIED") {
        await refresh();
        setError("Confirm your email first. We sent you a link when you signed up.");
      } else if (e instanceof IdentityError && e.fields.primaryLanguage) {
        setStep(1);
        setError("Choose your preferred language to finish.");
      } else setError(e instanceof IdentityError ? e.message : "We couldn't finish setting up.");
    } finally {
      setFinishing(false);
    }
  }

  return (
    <AuthCard
      wide
      eyebrow={`Step ${step + 1} of ${STEPS.length}`}
      title={
        [
          "Tell people who you are",
          "How do you like to talk?",
          "Say hello in your own voice",
          "You're in control",
        ][step] as string
      }
      lead={
        [
          "A photo and a line about you make it easier to start a conversation. All optional except your name.",
          "Language is the heart of VEYA. We use this to help you meet people you can talk with.",
          "A short voice introduction lets people hear you before they message. Completely optional.",
          "Choose who can find, see and contact you. You can change this any time in settings.",
        ][step] as string
      }
    >
      <div
        className={styles.progress}
        role="progressbar"
        aria-valuemin={1}
        aria-valuemax={STEPS.length}
        aria-valuenow={step + 1}
        aria-label="Setup progress"
      >
        {STEPS.map((s, i) => (
          <span key={s} className={`${styles.dot} ${i <= step ? styles.dotOn : ""}`} />
        ))}
      </div>
      {!me.emailVerified ? (
        <div className={styles.formOk} role="status">
          Confirm your email to finish. We sent a link to <strong>{me.email}</strong>. You can fill
          this in while you wait.
        </div>
      ) : null}
      {error ? (
        <div className={styles.formError} role="alert">
          {error}
        </div>
      ) : null}

      {step === 0 ? (
        <>
          <PhotoField me={me} onChange={setMe} />
          <ProfileFields
            me={me}
            section="basics"
            submitLabel="Save & continue"
            onSaved={(m) => {
              setMe(m);
              next();
            }}
            onSkip={next}
          />
        </>
      ) : null}
      {step === 1 ? (
        <ProfileFields
          me={me}
          section="about"
          submitLabel="Save & continue"
          onSaved={(m) => {
            setMe(m);
            next();
          }}
        />
      ) : null}
      {step === 2 ? (
        <>
          <VoiceIntroField me={me} onChange={setMe} />
          <div className={styles.actions}>
            <Button onClick={next}>{me.profile.voiceIntro ? "Continue" : "Skip for now"}</Button>
          </div>
        </>
      ) : null}
      {step === 3 ? (
        <>
          <PreferencesForm
            me={me}
            section="privacy"
            submitLabel="Save privacy choices"
            onSaved={setMe}
          />
          <div className={styles.actions}>
            <Button size="lg" loading={finishing} onClick={finish}>
              Finish & see my profile
            </Button>
          </div>
        </>
      ) : null}
      {step > 0 ? (
        <div className={styles.links}>
          <button
            type="button"
            className={styles.inlineLink}
            style={{ background: "none", border: 0, padding: 0, cursor: "pointer" }}
            onClick={() => setStep(step - 1)}
          >
            ← Back
          </button>
          <Link href="/settings">Finish later in settings</Link>
        </div>
      ) : null}
    </AuthCard>
  );
}
