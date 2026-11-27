import type { NotificationDto } from "@veya/shared";

export interface NotificationLine {
  text: string;
  href: string;
}

const who = (n: NotificationDto) => n.actor?.displayName ?? "Someone";
const people = (n: NotificationDto) =>
  n.count > 1 ? `${who(n)} and ${n.count - 1} other${n.count > 2 ? "s" : ""}` : who(n);

/** One plain sentence and a destination per notification. Never includes message or post content. */
export function describe(n: NotificationDto): NotificationLine {
  const post = n.postId ? `/p/${n.postId}` : "/express";
  const c = n.community;
  const comm = c ? `/c/${c.slug}` : "/communities";
  switch (n.kind) {
    case "follow":
      return {
        text: `${who(n)} started following you`,
        href: n.actor ? `/u/${n.actor.username}` : "/connections",
      };
    case "follow_request":
      return { text: `${who(n)} asked to follow you`, href: "/connections" };
    case "reaction":
      return { text: `${people(n)} reacted to your post`, href: post };
    case "reply":
      return {
        text: n.count > 1 ? `${people(n)} replied to your post` : `${who(n)} replied to your post`,
        href: post,
      };
    case "voice_reply":
      return { text: `${people(n)} replied to your post with their voice`, href: post };
    case "mention":
      return { text: `${who(n)} mentioned you`, href: post };
    case "message":
      return {
        text:
          n.count > 1 ? `${who(n)} sent you ${n.count} messages` : `${who(n)} sent you a message`,
        href: n.conversationId ? `/talk/${n.conversationId}` : "/talk",
      };
    case "invitation":
      return { text: `${who(n)} invited you to talk`, href: "/meet" };
    case "invitation_accepted":
      return { text: `${who(n)} accepted your invitation`, href: "/talk" };
    case "group_invite":
      return { text: `${who(n)} invited you to a group`, href: "/talk" };
    case "community_invite":
      return { text: `${who(n)} invited you to join ${c?.name ?? "a community"}`, href: comm };
    case "community_request":
      return {
        text:
          n.count > 1
            ? `${n.count} people asked to join ${c?.name ?? "your community"}`
            : `${who(n)} asked to join ${c?.name ?? "your community"}`,
        href: comm,
      };
    case "community_approved":
      return { text: `You're in. Welcome to ${c?.name ?? "the community"}`, href: comm };
    case "community_role":
      return { text: `You're now a moderator of ${c?.name ?? "a community"}`, href: comm };
    case "community_removed": {
      const reason =
        typeof n.data.reason === "string" && n.data.reason ? ` Reason: ${n.data.reason}` : "";
      const verb =
        n.data.action === "banned"
          ? "You were banned from"
          : n.data.action === "post"
            ? "A moderator removed your post in"
            : "You were removed from";
      return { text: `${verb} ${c?.name ?? "a community"}.${reason}`, href: comm };
    }
    case "community_discussion":
      return {
        text:
          n.count > 1
            ? `${n.count} new discussions in ${c?.name ?? "a community"}`
            : `New discussion in ${c?.name ?? "a community"}`,
        href: comm,
      };
    case "moderation":
      return {
        text: "A moderation decision about your account. See the details",
        href: "/settings/standing",
      };
    case "report_update":
      return {
        text: "We reviewed a report you sent. Thank you for helping keep VEYA safe",
        href: "/notifications",
      };
    case "reminder":
      return {
        text:
          n.data.about === "group"
            ? "A group invitation is still waiting for you"
            : n.data.about === "community"
              ? `An invitation to ${c?.name ?? "a community"} is still waiting for you`
              : "A conversation invitation is still waiting for you",
        href: n.data.about === "community" ? comm : n.data.about === "group" ? "/talk" : "/meet",
      };
  }
}
