import type { Metadata } from "next";
import { CreateCommunity } from "@/components/community/CreateCommunity";

export const metadata: Metadata = { title: "Create a community", robots: { index: false } };
export default function Page() {
  return <CreateCommunity />;
}
