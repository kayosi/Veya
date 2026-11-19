import type { Metadata } from "next";
import { ForgotPasswordForm } from "@/components/identity/AuthForms";

export const metadata: Metadata = { title: "Reset your password" };
export default function Page() {
  return <ForgotPasswordForm />;
}
