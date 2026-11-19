import type { Metadata } from "next";
import { LoginForm } from "@/components/identity/AuthForms";

export const metadata: Metadata = { title: "Sign in" };
export default function Page() {
  return <LoginForm />;
}
