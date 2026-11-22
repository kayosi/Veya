import type { Metadata } from "next";
import { ShareComposer } from "@/components/express/ShareComposer";

export const metadata: Metadata = { title: "Share", robots: { index: false } };
export default function Page() {
  return <ShareComposer />;
}
