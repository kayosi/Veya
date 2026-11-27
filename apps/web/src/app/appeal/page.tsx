import type { Metadata } from "next";
import { AppealSuspended } from "@/components/safety/AppealSuspended";

export const metadata: Metadata = { title: "Appeal a suspension", robots: { index: false } };
export default function Page() {
  return <AppealSuspended />;
}
