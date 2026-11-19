"use client";

import { usePathname, useRouter } from "next/navigation";
import { type ReactNode, useEffect } from "react";
import { useAuth } from "@/lib/auth";
import { Button } from "../Button";
import { StatePanel } from "../StatePanel";

/** Redirects signed-out visitors to sign-in. Convenience only: the API enforces access on every call. */
export function RequireAuth({
  children,
}: {
  children: (me: NonNullable<ReturnType<typeof useAuth>["me"]>) => ReactNode;
}) {
  const { status, me, refresh } = useAuth();
  const router = useRouter();
  const path = usePathname();
  useEffect(() => {
    if (status === "signedOut") router.replace(`/login?next=${encodeURIComponent(path)}`);
  }, [status, router, path]);
  if (status === "error")
    return (
      <StatePanel
        kind="error"
        title="We can't reach VEYA"
        description="Check your connection and try again."
        action={<Button onClick={() => void refresh()}>Try again</Button>}
      />
    );
  if (status !== "signedIn" || !me) return <StatePanel kind="loading" title="Loading…" />;
  return <>{children(me)}</>;
}
