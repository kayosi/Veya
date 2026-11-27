import type { Metadata } from "next";
import { StaffConsole } from "@/components/safety/StaffConsole";

export const metadata: Metadata = { title: "Moderation", robots: { index: false, follow: false } };
export default function Page() {
  return <StaffConsole />;
}
