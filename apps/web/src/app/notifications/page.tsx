import type { Metadata } from "next";
import { NotificationCenter } from "@/components/notifications/NotificationCenter";

export const metadata: Metadata = { title: "Notifications", robots: { index: false } };
export default function Page() {
  return <NotificationCenter />;
}
