"use client";

import Link from "next/link";
import { useAuth } from "@/lib/auth";
import { useNotifications } from "@/lib/notifications";
import { BellIcon } from "../Icons";
import styles from "./notifications.module.css";

/** The bell in the header. Shows the unread count; the page behind it lists everything. */
export function NotificationBell() {
  const { status, me } = useAuth();
  const { unread } = useNotifications();
  if (status !== "signedIn" || !me?.emailVerified) return null;
  const label = unread > 0 ? `Notifications, ${unread} unread` : "Notifications";
  return (
    <Link href="/notifications" className={styles.bell} aria-label={label}>
      <BellIcon />
      {unread > 0 ? (
        <span className={styles.badge} aria-hidden="true">
          {unread > 99 ? "99+" : unread}
        </span>
      ) : null}
    </Link>
  );
}
