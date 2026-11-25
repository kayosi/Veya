import type { Metadata } from "next";
import { CommunitiesPage } from "@/components/community/CommunitiesPage";

export const metadata: Metadata = { title: "Communities" };
export default function Page() {
  return <CommunitiesPage />;
}
