import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ConnectionsList } from "@/components/identity/ConnectionsList";

export const metadata: Metadata = { title: "Connections", robots: { index: false } };

export default async function Page({
  params,
}: {
  params: Promise<{ username: string; list: string }>;
}) {
  const { username, list } = await params;
  if (list !== "followers" && list !== "following" && list !== "shared") notFound();
  return <ConnectionsList kind={list} username={decodeURIComponent(username).toLowerCase()} />;
}
