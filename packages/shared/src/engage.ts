import type { PersonCard } from "./identity";

/** Social graph contracts (followers, following, mutual connections). */
export interface ConnectionCard extends PersonCard {
  /** The viewer follows this person. */
  following: boolean;
  /** This person follows the viewer. */
  followedBy: boolean;
  /** Both of the above. */
  mutual: boolean;
  isSelf: boolean;
}
export interface ConnectionsPage {
  items: ConnectionCard[];
  nextCursor: string | null;
}
