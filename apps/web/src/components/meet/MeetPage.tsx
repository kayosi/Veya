"use client";

import type { InterestDto } from "@veya/shared";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { idApi } from "@/lib/identity-client";
import identity from "../identity/identity.module.css";
import { RequireAuth } from "../identity/RequireAuth";
import { StatePanel } from "../StatePanel";
import { AvailabilityPanel } from "./AvailabilityPanel";
import { DiscoverFeed } from "./DiscoverFeed";
import { InvitationsInbox } from "./InvitationsInbox";
import styles from "./meet.module.css";

type Tab = "discover" | "invitations" | "availability";
const TABS: { id: Tab; label: string }[] = [
  { id: "discover", label: "Discover" },
  { id: "invitations", label: "Invitations" },
  { id: "availability", label: "Your availability" },
];

export function MeetPage() {
  return (
    <RequireAuth>
      {(me) => (
        <MeetBody ready={me.emailVerified && me.onboardingCompleted} verified={me.emailVerified} />
      )}
    </RequireAuth>
  );
}

function MeetBody({ ready, verified }: { ready: boolean; verified: boolean }) {
  const [tab, setTab] = useState<Tab>("discover");
  const [catalog, setCatalog] = useState<InterestDto[]>([]);
  const [pending, setPending] = useState(0);

  useEffect(() => {
    idApi
      .interests()
      .then((r) => setCatalog(r.items))
      .catch(() => undefined);
  }, []);
  useEffect(() => {
    if (ready)
      idApi
        .invitationSummary()
        .then((r) => setPending(r.received))
        .catch(() => undefined);
  }, [ready]);
  const setCount = useCallback((n: number) => setPending(n), []);

  if (!ready)
    return (
      <div className={identity.stack}>
        <StatePanel
          kind="empty"
          title={
            verified ? "Finish your profile to meet people" : "Confirm your email to meet people"
          }
          description={
            verified
              ? "People discover you, and you discover them, once your profile is set up. It takes a minute."
              : "We ask for a confirmed email before you can invite anyone. It helps keep VEYA friendly."
          }
          action={
            <Link href={verified ? "/onboarding" : "/settings"} className={identity.inlineLink}>
              {verified ? "Set up my profile" : "Go to my account"}
            </Link>
          }
        />
      </div>
    );

  return (
    <div className={styles.page}>
      <div className={identity.head}>
        <h1 className={identity.title}>Meet people</h1>
        <p className={identity.lead}>Find someone interesting and say hello. No posting needed.</p>
      </div>
      <div className={styles.tabs} role="tablist" aria-label="Meet sections">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            aria-label={
              t.id === "invitations" && pending > 0 ? `Invitations, ${pending} waiting` : undefined
            }
            className={`${styles.tab} ${tab === t.id ? styles.tabOn : ""}`}
            onClick={() => setTab(t.id)}
          >
            {t.label}
            {t.id === "invitations" && pending > 0 ? (
              <span className={styles.badge}>{pending}</span>
            ) : null}
          </button>
        ))}
      </div>
      {tab === "discover" ? <DiscoverFeed catalog={catalog} /> : null}
      {tab === "invitations" ? <InvitationsInbox catalog={catalog} onCount={setCount} /> : null}
      {tab === "availability" ? <AvailabilityPanel catalog={catalog} /> : null}
    </div>
  );
}
