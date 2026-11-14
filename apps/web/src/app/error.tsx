"use client";

import { Button } from "@/components/Button";
import { StatePanel } from "@/components/StatePanel";

export default function ErrorPage({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <StatePanel
      kind="error"
      title="Something went wrong"
      description={
        error.digest ? `Please try again. Reference: ${error.digest}` : "Please try again."
      }
      action={<Button onClick={reset}>Try again</Button>}
    />
  );
}
