import type { Metadata } from "next";
import { Suspense } from "react";
import { ShareComposer } from "@/components/express/ShareComposer";

export const metadata: Metadata = { title: "Share", robots: { index: false } };
export default function Page() {
  return (
    <Suspense fallback={null}>
      <ShareComposer />
    </Suspense>
  );
}
