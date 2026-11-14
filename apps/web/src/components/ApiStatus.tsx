"use client";

import { readinessSchema } from "@veya/shared";
import { useCallback, useEffect, useState } from "react";
import { ApiClientError, apiGet } from "@/lib/api-client";
import { Button } from "./Button";
import { StatePanel } from "./StatePanel";

type State =
  | { kind: "loading" }
  | { kind: "ready" }
  | { kind: "degraded" }
  | { kind: "unreachable"; reason: string };

/**
 * Live check against the real API's /ready endpoint. This is a genuine end-to-end call
 * (browser → API → database), not a mock, and shows every state a screen must handle.
 */
export function ApiStatus() {
  const [state, setState] = useState<State>({ kind: "loading" });

  const check = useCallback(async (signal?: AbortSignal) => {
    setState({ kind: "loading" });
    try {
      const body = await apiGet("/ready", readinessSchema, {
        // /ready answers 503 with a valid body when the database is down.
        acceptStatuses: [503],
        ...(signal ? { signal } : {}),
      });
      setState({ kind: body.status === "ready" ? "ready" : "degraded" });
    } catch (err) {
      if (signal?.aborted) return;
      const reason =
        err instanceof ApiClientError
          ? err.kind === "timeout"
            ? "The server took too long to answer."
            : "Could not reach the server. Is the API running?"
          : "Something unexpected happened.";
      setState({ kind: "unreachable", reason });
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void check(controller.signal);
    return () => controller.abort();
  }, [check]);

  switch (state.kind) {
    case "loading":
      return <StatePanel compact kind="loading" title="Checking the VEYA API…" />;
    case "ready":
      return (
        <StatePanel
          compact
          kind="success"
          title="API and database are up"
          description="This answer came from the live API, not a mock."
        />
      );
    case "degraded":
      return (
        <StatePanel
          compact
          kind="error"
          title="API is running, database is not"
          description="Start PostgreSQL (pnpm db:up) and apply migrations (pnpm db:migrate)."
          action={
            <Button variant="secondary" onClick={() => void check()}>
              Check again
            </Button>
          }
        />
      );
    case "unreachable":
      return (
        <StatePanel
          compact
          kind="error"
          title="Can't reach the API"
          description={state.reason}
          action={
            <Button variant="secondary" onClick={() => void check()}>
              Try again
            </Button>
          }
        />
      );
  }
}
