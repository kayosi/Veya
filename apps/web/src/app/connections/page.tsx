import type { Metadata } from "next";
import { MutualConnections } from "@/components/identity/ConnectionsList";

export const metadata: Metadata = { title: "Mutual connections", robots: { index: false } };

export default function Page() {
  return <MutualConnections />;
}
