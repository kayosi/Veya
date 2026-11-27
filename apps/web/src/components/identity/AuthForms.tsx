"use client";

import { registerSchema, resetPasswordSchema, usernameSchema } from "@veya/shared";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { type FormEvent, Suspense, useEffect, useState } from "react";
import { useAuth } from "@/lib/auth";
import { IdentityError, idApi } from "@/lib/identity-client";
import { Button } from "../Button";
import { StatePanel } from "../StatePanel";
import { TextField } from "../TextField";
import { AuthCard } from "./AuthCard";
import { CheckboxField } from "./Fields";
import styles from "./identity.module.css";

type Fields = Record<string, string>;
const fieldsFromZod = (issues: { path: PropertyKey[]; message: string }[]): Fields => {
  const out: Fields = {};
  for (const i of issues) {
    const k = String(i.path[0] ?? "form");
    if (!out[k]) out[k] = i.message;
  }
  return out;
};
const messageOf = (e: unknown) =>
  e instanceof IdentityError ? e.message : "Something went wrong. Please try again.";

export function RegisterForm() {
  const [v, setV] = useState({ email: "", password: "", username: "", displayName: "" });
  const [age, setAge] = useState(false);
  const [terms, setTerms] = useState(false);
  const [fields, setFields] = useState<Fields>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [availability, setAvailability] = useState<"idle" | "checking" | "free" | "taken">("idle");

  // Debounced username availability. Purely advisory: the server decides at submit time.
  useEffect(() => {
    const parsed = usernameSchema.safeParse(v.username);
    if (!parsed.success) return setAvailability("idle");
    setAvailability("checking");
    const t = setTimeout(() => {
      idApi
        .usernameAvailable(parsed.data)
        .then((r) => setAvailability(r.available ? "free" : "taken"))
        .catch(() => setAvailability("idle"));
    }, 400);
    return () => clearTimeout(t);
  }, [v.username]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setFormError(null);
    const parsed = registerSchema.safeParse({ ...v, ageConfirmed: age, acceptTerms: terms });
    if (!parsed.success) return setFields(fieldsFromZod(parsed.error.issues));
    setFields({});
    setBusy(true);
    try {
      await idApi.register(parsed.data);
      setSentTo(parsed.data.email);
    } catch (err) {
      if (err instanceof IdentityError && Object.keys(err.fields).length) setFields(err.fields);
      else setFormError(messageOf(err));
    } finally {
      setBusy(false);
    }
  }

  if (sentTo) return <CheckInbox email={sentTo} />;
  const set = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setV({ ...v, [k]: e.target.value });
  return (
    <AuthCard
      eyebrow="Join VEYA"
      title="Create your account"
      lead="Meet people, talk naturally and express yourself. It takes a minute."
    >
      <form className={styles.form} onSubmit={submit} noValidate>
        {formError ? (
          <div className={styles.formError} role="alert">
            {formError}
          </div>
        ) : null}
        <TextField
          label="Your name"
          autoComplete="name"
          value={v.displayName}
          onChange={set("displayName")}
          error={fields.displayName}
          maxLength={60}
        />
        <TextField
          label="Username"
          autoComplete="username"
          autoCapitalize="none"
          spellCheck={false}
          value={v.username}
          onChange={set("username")}
          error={fields.username}
          maxLength={30}
          hint={
            availability === "free"
              ? "✓ Available"
              : availability === "taken"
                ? "That username isn't available."
                : availability === "checking"
                  ? "Checking…"
                  : "Lowercase letters, numbers and underscores. People find you by this."
          }
        />
        <TextField
          label="Email"
          type="email"
          inputMode="email"
          autoComplete="email"
          value={v.email}
          onChange={set("email")}
          error={fields.email}
          hint="We'll send a confirmation link. We never show it to other people."
        />
        <TextField
          label="Password"
          type="password"
          autoComplete="new-password"
          value={v.password}
          onChange={set("password")}
          error={fields.password}
          hint="At least 10 characters. A few unrelated words works well."
        />
        <CheckboxField
          checked={age}
          onChange={setAge}
          error={fields.ageConfirmed}
          label="I am at least 16 years old."
        />
        <CheckboxField
          checked={terms}
          onChange={setTerms}
          error={fields.acceptTerms}
          label={
            <>
              I accept the terms and privacy notice.{" "}
              <span className={styles.muted}>(Draft text. Replace before launch.)</span>
            </>
          }
        />
        <Button type="submit" size="lg" block loading={busy}>
          Create account
        </Button>
      </form>
      <p className={styles.links}>
        Already have an account? <Link href="/login">Sign in</Link>
      </p>
    </AuthCard>
  );
}

function CheckInbox({ email }: { email: string }) {
  const [state, setState] = useState<"idle" | "sending" | "sent">("idle");
  return (
    <AuthCard
      eyebrow="Almost there"
      title="Check your email"
      lead={
        <>
          If <strong>{email}</strong> can be used for a new account, we've sent a confirmation link.
          It works once and expires in 24 hours.
        </>
      }
    >
      <p className={styles.muted}>
        Nothing arrived? Check spam, or ask for a new link. If you already have an account, we've
        emailed you about that instead.
      </p>
      <div className={styles.actions}>
        <Button
          variant="secondary"
          loading={state === "sending"}
          disabled={state === "sent"}
          onClick={async () => {
            setState("sending");
            await idApi.resendVerification(email).catch(() => undefined);
            setState("sent");
          }}
        >
          {state === "sent" ? "If it exists, a new link is on its way" : "Send a new link"}
        </Button>
        <Link href="/login" className={styles.inlineLink}>
          Go to sign in
        </Link>
      </div>
    </AuthCard>
  );
}

function LoginInner() {
  const { login, status, me, refresh } = useAuth();
  const router = useRouter();
  const next = useSearchParams().get("next");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState(false);

  const go = (onboarded: boolean, username: string) =>
    router.replace(
      next?.startsWith("/") && !next.startsWith("//")
        ? next
        : onboarded
          ? `/u/${username}`
          : "/onboarding",
    );

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const user = await login(email.trim(), password);
      if (user.status === "pending_deletion") setPending(true);
      else go(user.onboardingCompleted, user.profile.username);
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  }

  if (pending && me) {
    return (
      <AuthCard
        eyebrow="Welcome back"
        title="Your account is scheduled for deletion"
        lead={`It will be permanently deleted on ${me.deletionScheduledFor ? new Date(me.deletionScheduledFor).toLocaleDateString() : "the scheduled date"}. Do you want to keep it?`}
      >
        <div className={styles.actions}>
          <Button
            onClick={async () => {
              await idApi.cancelDeletion();
              await refresh();
              go(me.onboardingCompleted, me.profile.username);
            }}
          >
            Keep my account
          </Button>
          <Button
            variant="ghost"
            onClick={() => {
              void idApi.logout().then(() => router.replace("/"));
            }}
          >
            Sign out
          </Button>
        </div>
      </AuthCard>
    );
  }
  if (status === "signedIn" && me && !pending) {
    return (
      <AuthCard title="You're signed in" lead={`Signed in as @${me.profile.username}.`}>
        <div className={styles.actions}>
          <Button onClick={() => go(me.onboardingCompleted, me.profile.username)}>Continue</Button>
        </div>
      </AuthCard>
    );
  }
  return (
    <AuthCard eyebrow="Welcome back" title="Sign in">
      <form className={styles.form} onSubmit={submit}>
        {error ? (
          <div className={styles.formError} role="alert">
            {error}
            {error.includes("suspended") ? (
              <>
                {" "}
                <Link href="/appeal" className={styles.inlineLink}>
                  Appeal this decision
                </Link>
              </>
            ) : null}
          </div>
        ) : null}
        <TextField
          label="Email"
          type="email"
          inputMode="email"
          autoComplete="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          required
        />
        <TextField
          label="Password"
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          required
        />
        <Button type="submit" size="lg" block loading={busy}>
          Sign in
        </Button>
      </form>
      <p className={styles.links}>
        <Link href="/forgot-password">Forgot your password?</Link>
        <Link href="/register">Create an account</Link>
      </p>
    </AuthCard>
  );
}
export const LoginForm = () => (
  <Suspense fallback={null}>
    <LoginInner />
  </Suspense>
);

/** Reads ?token= and calls the matching endpoint once. Used for email verification and email-change confirmation. */
function TokenScreen({
  title,
  doing,
  done,
  run,
  after,
}: {
  title: string;
  doing: string;
  done: string;
  run: (token: string) => Promise<void>;
  after: { href: string; label: string };
}) {
  const token = useSearchParams().get("token");
  const [state, setState] = useState<"working" | "ok" | "failed">("working");
  const [message, setMessage] = useState("");
  // biome-ignore lint/correctness/useExhaustiveDependencies: run once per token
  useEffect(() => {
    if (!token) {
      setState("failed");
      setMessage("This link is incomplete. Open the link from your email again.");
      return;
    }
    run(token)
      .then(() => setState("ok"))
      .catch((e) => {
        setState("failed");
        setMessage(messageOf(e));
      });
  }, [token]);
  return (
    <AuthCard title={title}>
      {state === "working" ? <StatePanel kind="loading" title={doing} /> : null}
      {state === "ok" ? (
        <StatePanel
          kind="success"
          title={done}
          action={
            <Link href={after.href} className={styles.inlineLink}>
              {after.label}
            </Link>
          }
        />
      ) : null}
      {state === "failed" ? (
        <StatePanel
          kind="error"
          title="That link didn't work"
          description={message}
          action={
            <Link href="/login" className={styles.inlineLink}>
              Go to sign in
            </Link>
          }
        />
      ) : null}
    </AuthCard>
  );
}
export const VerifyEmailScreen = () => (
  <Suspense fallback={null}>
    <TokenScreen
      title="Confirming your email"
      doing="Confirming…"
      done="Email confirmed. You're all set."
      run={(t) => idApi.verifyEmail(t)}
      after={{ href: "/login", label: "Sign in" }}
    />
  </Suspense>
);
export const ConfirmEmailScreen = () => (
  <Suspense fallback={null}>
    <TokenScreen
      title="Confirming your new email"
      doing="Confirming…"
      done="Your email address was updated."
      run={(t) => idApi.confirmEmailChange(t)}
      after={{ href: "/settings", label: "Back to settings" }}
    />
  </Suspense>
);

export function ForgotPasswordForm() {
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await idApi.forgotPassword(email.trim());
      setSent(true);
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  }
  if (sent)
    return (
      <AuthCard
        title="Check your email"
        lead="If there's a VEYA account for that address, we've sent a link to reset your password. It works once and expires in 1 hour."
      >
        <Link href="/login" className={styles.inlineLink}>
          Back to sign in
        </Link>
      </AuthCard>
    );
  return (
    <AuthCard
      eyebrow="Account recovery"
      title="Reset your password"
      lead="Enter your email and we'll send you a reset link."
    >
      <form className={styles.form} onSubmit={submit}>
        {error ? (
          <div className={styles.formError} role="alert">
            {error}
          </div>
        ) : null}
        <TextField
          label="Email"
          type="email"
          inputMode="email"
          autoComplete="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          required
        />
        <Button type="submit" size="lg" block loading={busy}>
          Send reset link
        </Button>
      </form>
    </AuthCard>
  );
}

function ResetInner() {
  const token = useSearchParams().get("token") ?? "";
  const [password, setPassword] = useState("");
  const [fields, setFields] = useState<Fields>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const parsed = resetPasswordSchema.safeParse({ token: token.padEnd(20, "_"), password });
    if (!parsed.success && parsed.error.issues.some((i) => i.path[0] === "password"))
      return setFields(fieldsFromZod(parsed.error.issues));
    setFields({});
    setBusy(true);
    try {
      await idApi.resetPassword(token, password);
      setDone(true);
    } catch (err) {
      if (err instanceof IdentityError && err.fields.password)
        setFields({ password: err.fields.password });
      else setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  }
  if (!token)
    return (
      <AuthCard
        title="Reset link needed"
        lead="Open the reset link from your email, or request a new one."
      >
        <Link href="/forgot-password" className={styles.inlineLink}>
          Request a new link
        </Link>
      </AuthCard>
    );
  if (done)
    return (
      <AuthCard
        title="Password updated"
        lead="You were signed out everywhere for safety. Sign in with your new password."
      >
        <Link href="/login" className={styles.inlineLink}>
          Sign in
        </Link>
      </AuthCard>
    );
  return (
    <AuthCard eyebrow="Account recovery" title="Choose a new password">
      <form className={styles.form} onSubmit={submit} noValidate>
        {error ? (
          <div className={styles.formError} role="alert">
            {error}
          </div>
        ) : null}
        <TextField
          label="New password"
          type="password"
          autoComplete="new-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          error={fields.password}
          hint="At least 10 characters."
        />
        <Button type="submit" size="lg" block loading={busy}>
          Update password
        </Button>
      </form>
    </AuthCard>
  );
}
export const ResetPasswordForm = () => (
  <Suspense fallback={null}>
    <ResetInner />
  </Suspense>
);
