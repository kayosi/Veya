"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useAuth } from "@/lib/auth";
import { mediaSrc } from "@/lib/identity-client";
import { Avatar } from "./Avatar";
import { Button } from "./Button";

export function HeaderAccount() {
  const { status, me, logout } = useAuth();
  const router = useRouter();
  if (status === "loading") return null;
  if (status !== "signedIn" || !me) {
    return (
      <Link href="/login" style={{ fontWeight: 600 }}>
        Sign in
      </Link>
    );
  }
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: "0.5rem" }}>
      <Link href={`/u/${me.profile.username}`} aria-label="Your profile">
        <Avatar name={me.profile.displayName} src={mediaSrc(me.profile.avatarUrl)} size="sm" />
      </Link>
      <Button
        variant="ghost"
        onClick={async () => {
          await logout();
          router.replace("/");
        }}
      >
        Sign out
      </Button>
    </span>
  );
}
