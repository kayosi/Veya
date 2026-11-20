import type { Reason } from "@veya/shared";
import { languageName } from "@/lib/reference-data";

/** Plain-language sentence for each recommendation reason. Every suggestion can say why it was made. */
export function reasonText(r: Reason, interestLabel: (slug: string) => string): string {
  const list = (items: string[] = []) => items.join(", ");
  switch (r.code) {
    case "available_now":
      return "Available to talk now";
    case "shared_interests":
      return `You both like ${list((r.items ?? []).map(interestLabel))}`;
    case "topic_match":
      return `Wants to talk about ${list((r.items ?? []).map(interestLabel))}`;
    case "shared_languages":
      return `You both speak ${list((r.items ?? []).map(languageName))}`;
    case "mutual_connections":
      return r.count === 1 ? "1 mutual connection" : `${r.count} mutual connections`;
    case "open_to_meeting":
      return "Open to meeting new people";
    case "open_to_groups":
      return "Up for group conversations";
    case "same_country":
      return "From your country";
    case "new_member":
      return "New to VEYA";
  }
}
