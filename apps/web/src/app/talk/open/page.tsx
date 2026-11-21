import type { Metadata } from "next";
import { Suspense } from "react";
import { OpenChat } from "@/components/talk/OpenChat";

export const metadata: Metadata = { title: "Opening conversation", robots: { index: false } };
export default function Page() {
  return (
    <Suspense>
      <OpenChat />
    </Suspense>
  );
}
