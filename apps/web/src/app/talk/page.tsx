import type { Metadata } from "next";
import { TalkPage } from "@/components/talk/TalkPage";

export const metadata: Metadata = { title: "Messages", robots: { index: false } };
export default function Page() {
  return <TalkPage />;
}
