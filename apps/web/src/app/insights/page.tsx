import type { Metadata } from "next";
import { InsightsPage } from "@/components/discover/Insights";

export const metadata: Metadata = { title: "Your insights", robots: { index: false } };
export default function Page() {
  return <InsightsPage />;
}
