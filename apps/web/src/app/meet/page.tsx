import type { Metadata } from "next";
import { MeetPage } from "@/components/meet/MeetPage";

export const metadata: Metadata = { title: "Meet people", robots: { index: false } };
export default function Page() {
  return <MeetPage />;
}
