import type { Metadata } from "next";
import { VerifyEmailScreen } from "@/components/identity/AuthForms";

export const metadata: Metadata = { title: "Confirm your email", robots: { index: false } };
export default function Page() {
  return <VerifyEmailScreen />;
}
