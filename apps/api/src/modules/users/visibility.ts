/**
 * THE single place that decides who may see and contact whom. Every route goes through these pure
 * functions, so the rules are testable in isolation and cannot drift between endpoints.
 */
export type ProfileVisibility = "public" | "members" | "followers";
export type ContactPolicy = "everyone" | "following" | "nobody";

export interface Relation {
  /** The viewer has blocked the target. */
  blockedByViewer: boolean;
  /** The target has blocked the viewer. */
  blockedByTarget: boolean;
  /** Status of viewer → target follow. */
  viewerFollows: "active" | "pending" | null;
  /** Status of target → viewer follow. */
  targetFollows: "active" | "pending" | null;
}
export const NO_RELATION: Relation = {
  blockedByViewer: false,
  blockedByTarget: false,
  viewerFollows: null,
  targetFollows: null,
};

export interface TargetState {
  userId: string;
  accountStatus: string;
  onboardingCompleted: boolean;
  profileVisibility: ProfileVisibility;
}

/** none = behaves as if the account does not exist. limited = name and photo only. full = everything. */
export type Access = "none" | "limited" | "full";

export function resolveAccess(
  viewerId: string | null,
  target: TargetState,
  relation: Relation,
): Access {
  if (viewerId === target.userId) return target.accountStatus === "active" ? "full" : "none";
  if (target.accountStatus !== "active" || !target.onboardingCompleted) return "none";
  if (relation.blockedByViewer || relation.blockedByTarget) return "none";
  switch (target.profileVisibility) {
    case "public":
      return "full";
    case "members":
      return viewerId ? "full" : "limited";
    case "followers":
      return relation.viewerFollows === "active" ? "full" : "limited";
  }
}

/** Whether `viewer` may message/invite the target, given the TARGET's policy. */
export function contactAllowed(policy: ContactPolicy, relation: Relation): boolean {
  if (relation.blockedByViewer || relation.blockedByTarget) return false;
  if (policy === "everyone") return true;
  if (policy === "nobody") return false;
  return relation.targetFollows === "active"; // "following": people the target follows
}

/** Whether the target may appear in discovery results shown to the viewer. */
export function discoverable(
  target: TargetState & { discoveryVisibility: "everyone" | "hidden" },
  relation: Relation,
  viewerId: string | null,
): boolean {
  if (viewerId === target.userId) return false; // you never discover yourself
  if (target.discoveryVisibility === "hidden") return false;
  return resolveAccess(viewerId, target, relation) !== "none";
}
