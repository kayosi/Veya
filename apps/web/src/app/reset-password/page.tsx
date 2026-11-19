import type { Metadata } from "next";
import { ResetPasswordForm } from "@/components/identity/AuthForms";

export const metadata: Metadata = { title: "Choose a new password", robots: { index: false } };
export default function Page() {
  return <ResetPasswordForm />;
}
