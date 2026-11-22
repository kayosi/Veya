import type { Metadata } from "next";
import { ThreadView } from "@/components/express/ThreadView";

// Post content depends on who is looking, so the page is rendered in the browser and is not indexed.
export const metadata: Metadata = { title: "Post", robots: { index: false } };
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <ThreadView id={id} />;
}
