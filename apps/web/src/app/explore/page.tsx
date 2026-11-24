import type { Metadata } from "next";
import { Suspense } from "react";
import { Explore } from "@/components/discover/Explore";
import { StatePanel } from "@/components/StatePanel";

export const metadata: Metadata = { title: "Explore" };
export default function Page() {
  return (
    <Suspense fallback={<StatePanel kind="loading" title="Loading…" />}>
      <Explore />
    </Suspense>
  );
}
