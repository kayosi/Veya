import type { Metadata } from "next";
import { ConfirmEmailScreen } from "@/components/identity/AuthForms";

export const metadata: Metadata = { title: "Confirm new email", robots: { index: false } };
export default function Page() {
  return <ConfirmEmailScreen />;
}
