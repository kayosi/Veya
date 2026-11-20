"use client";

import type { DiscoverCard, InterestDto } from "@veya/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { IdentityError, idApi } from "@/lib/identity-client";
import { Button } from "../Button";
import { StatePanel } from "../StatePanel";
import { activeFilterCount, type DiscoverFilters, Filters, NO_FILTERS, toQuery } from "./Filters";
import styles from "./meet.module.css";
import { PersonCardView } from "./PersonCardView";

type State =
  | { kind: "loading" }
  | { kind: "error"; message: string; code?: string | undefined }
  | { kind: "ready"; items: DiscoverCard[]; next: string | null };

export function DiscoverFeed({ catalog }: { catalog: InterestDto[] }) {
  const [filters, setFilters] = useState<DiscoverFilters>(NO_FILTERS);
  const [showFilters, setShowFilters] = useState(false);
  const [state, setState] = useState<State>({ kind: "loading" });
  const [more, setMore] = useState<"idle" | "loading" | "error">("idle");
  const request = useRef(0);
  const label = useCallback(
    (slug: string) => catalog.find((c) => c.slug === slug)?.label ?? slug,
    [catalog],
  );

  const load = useCallback(async (f: DiscoverFilters) => {
    const mine = ++request.current;
    setState({ kind: "loading" });
    try {
      const page = await idApi.discover({ ...toQuery(f), limit: "20" });
      if (mine === request.current)
        setState({ kind: "ready", items: page.items, next: page.nextCursor });
    } catch (e) {
      if (mine !== request.current) return;
      setState({
        kind: "error",
        message: e instanceof IdentityError ? e.message : "Something went wrong.",
        code: e instanceof IdentityError ? e.code : undefined,
      });
    }
  }, []);

  useEffect(() => {
    void load(filters);
  }, [filters, load]);

  async function loadMore() {
    if (state.kind !== "ready" || !state.next) return;
    const mine = request.current;
    setMore("loading");
    try {
      const page = await idApi.discover({ ...toQuery(filters), limit: "20", cursor: state.next });
      if (mine !== request.current) return;
      setState((s) => {
        if (s.kind !== "ready") return s;
        const seen = new Set(s.items.map((i) => i.username));
        return {
          kind: "ready",
          items: [...s.items, ...page.items.filter((i) => !seen.has(i.username))],
          next: page.nextCursor,
        };
      });
      setMore("idle");
    } catch {
      setMore("error");
    }
  }

  const count = activeFilterCount(filters);
  return (
    <div className={styles.page}>
      <div className={styles.row}>
        <p className={styles.fine}>
          Suggestions come from interests, languages and mutual connections, never from your
          activity or exact location.
        </p>
        <Button
          variant="secondary"
          aria-expanded={showFilters}
          onClick={() => setShowFilters((v) => !v)}
        >
          Filters{count ? ` (${count})` : ""}
        </Button>
      </div>
      {showFilters ? (
        <>
          <Filters value={filters} onChange={setFilters} catalog={catalog} />
          {count ? (
            <div>
              <Button variant="ghost" onClick={() => setFilters(NO_FILTERS)}>
                Clear filters
              </Button>
            </div>
          ) : null}
        </>
      ) : null}

      {state.kind === "loading" ? <StatePanel kind="loading" title="Finding people…" /> : null}
      {state.kind === "error" ? (
        <StatePanel
          kind="error"
          title={
            state.code === "FORBIDDEN"
              ? "Finish your profile to meet people"
              : "We couldn't load people"
          }
          description={state.message}
          action={<Button onClick={() => load(filters)}>Try again</Button>}
        />
      ) : null}
      {state.kind === "ready" && state.items.length === 0 ? (
        <StatePanel
          kind="empty"
          title={count ? "No one matches those filters yet" : "No new people to suggest right now"}
          description={
            count
              ? "Try fewer filters. VEYA is growing, and new people join every day."
              : "Add more interests and languages to your profile, or check back soon."
          }
          action={
            count ? (
              <Button onClick={() => setFilters(NO_FILTERS)}>Clear filters</Button>
            ) : undefined
          }
        />
      ) : null}
      {state.kind === "ready" && state.items.length > 0 ? (
        <>
          <div className={styles.grid}>
            {state.items.map((c) => (
              <PersonCardView
                key={c.username}
                card={c}
                label={label}
                onChange={(next) =>
                  setState((s) =>
                    s.kind === "ready"
                      ? {
                          ...s,
                          items: s.items.map((x) => (x.username === next.username ? next : x)),
                        }
                      : s,
                  )
                }
              />
            ))}
          </div>
          {state.next ? (
            <div className={styles.actions}>
              <Button variant="secondary" loading={more === "loading"} onClick={loadMore}>
                Show more people
              </Button>
              {more === "error" ? (
                <span className={styles.error} role="alert">
                  Couldn't load more. Try again.
                </span>
              ) : null}
            </div>
          ) : (
            <p className={styles.fine}>That's everyone for now.</p>
          )}
        </>
      ) : null}
    </div>
  );
}
