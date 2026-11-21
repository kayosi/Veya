import type { Metadata } from "next";
import { ThreadPage } from "@/components/talk/ThreadPage";

export const metadata: Metadata = { title: "Conversation", robots: { index: false } };
export default function Page() {
  return <ThreadPage />;
}
