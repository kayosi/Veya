import type { Metadata } from "next";
import { Onboarding } from "@/components/identity/Onboarding";

export const metadata: Metadata = { title: "Set up your profile", robots: { index: false } };
export default function Page() {
  return <Onboarding />;
}
