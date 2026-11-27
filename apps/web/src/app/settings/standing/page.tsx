import type { Metadata } from "next";
import { AccountStanding } from "@/components/safety/AccountStanding";

export const metadata: Metadata = { title: "Account standing", robots: { index: false } };
export default function Page() {
  return <AccountStanding />;
}
