"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { IdentityError } from "@/lib/identity-client";
import { talkApi } from "@/lib/talk-client";
import { RequireAuth } from "../identity/RequireAuth";
import { StatePanel } from "../StatePanel";

/** `/talk/open?u=name` finds or opens the conversation with that person, then goes to it. */
export function OpenChat() {
  return (
    <RequireAuth>
      {(me) =>
        me.emailVerified ? <Opener /> : <StatePanel kind="empty" title="Confirm your email first" />
      }
    </RequireAuth>
  );
}

function Opener() {
  const username = useSearchParams().get("u") ?? "";
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!username) return setError("Who would you like to message?");
    talkApi
      .start(username)
      .then((r) => router.replace(`/talk/${r.conversation.id}`))
      .catch((e) =>
        setError(e instanceof IdentityError ? e.message : "We couldn't open that conversation."),
      );
  }, [username, router]);
  if (error)
    return (
      <StatePanel
        kind="empty"
        title="We couldn't open that conversation"
        description={error}
        action={<Link href="/talk">Back to messages</Link>}
      />
    );
  return <StatePanel kind="loading" title="Opening conversation…" />;
}
