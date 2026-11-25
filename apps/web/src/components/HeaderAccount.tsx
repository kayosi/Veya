"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useAuth } from "@/lib/auth";
import { mediaSrc } from "@/lib/identity-client";
import { Avatar } from "./Avatar";
import { Button } from "./Button";
import styles from "./HeaderAccount.module.css";
import { NotificationBell } from "./notifications/NotificationBell";

export function HeaderAccount() {
  const { status, me, logout } = useAuth();
  const router = useRouter();
  if (status === "loading") return null;
  if (status !== "signedIn" || !me) {
    return (
      <Link href="/login" className={styles.signIn}>
        Sign in
      </Link>
    );
  }
  return (
    <span className={styles.account}>
      <NotificationBell />
      <Link href={`/u/${me.profile.username}`} aria-label="Your profile">
        <Avatar name={me.profile.displayName} src={mediaSrc(me.profile.avatarUrl)} size="sm" />
      </Link>
      <Button
        variant="ghost"
        className={styles.signOut}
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
