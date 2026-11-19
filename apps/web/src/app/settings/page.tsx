import type { Metadata } from "next";
import { Settings } from "@/components/identity/Settings";

export const metadata: Metadata = { title: "Account", robots: { index: false } };
export default function Page() {
  return <Settings />;
}
