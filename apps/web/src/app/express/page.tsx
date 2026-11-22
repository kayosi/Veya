import type { Metadata } from "next";
import { FeedPage } from "@/components/express/FeedPage";

export const metadata: Metadata = { title: "Express" };
export default async function Page({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const { tab } = await searchParams;
  return <FeedPage {...(tab ? { initialTab: tab } : {})} />;
}
