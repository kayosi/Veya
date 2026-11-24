import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { TopicPage } from "@/components/discover/TopicPage";

const TAG = /^[\p{L}\p{N}_]{2,40}$/u;
export async function generateMetadata({
  params,
}: {
  params: Promise<{ tag: string }>;
}): Promise<Metadata> {
  const { tag } = await params;
  return { title: `#${decodeURIComponent(tag)}` };
}
export default async function Page({ params }: { params: Promise<{ tag: string }> }) {
  const tag = decodeURIComponent((await params).tag)
    .normalize("NFKC")
    .toLowerCase();
  if (!TAG.test(tag)) notFound();
  return <TopicPage tag={tag} />;
}
