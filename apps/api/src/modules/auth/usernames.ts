/**
 * Impersonation protection for usernames. Official-sounding names are reserved, and look-alikes
 * (v3ya, adm1n, supp0rt) are caught by comparing a "skeleton" with confusable characters folded.
 * Display names are not skeleton-checked; a verification badge is the long-term answer (docs/identity.md).
 */
const RESERVED = [
  "veya",
  "admin",
  "administrator",
  "support",
  "help",
  "helpdesk",
  "staff",
  "team",
  "official",
  "security",
  "moderator",
  "moderation",
  "mod",
  "trust",
  "safety",
  "abuse",
  "root",
  "system",
  "sysadmin",
  "api",
  "www",
  "mail",
  "email",
  "news",
  "press",
  "legal",
  "privacy",
  "terms",
  "about",
  "login",
  "logout",
  "signin",
  "signup",
  "register",
  "settings",
  "account",
  "me",
  "user",
  "users",
  "null",
  "undefined",
  "anonymous",
  "everyone",
  "here",
  "channel",
  "contact",
  "billing",
  "careers",
  "jobs",
  "blog",
  "status",
  "app",
  "web",
  "dev",
  "developer",
  "feedback",
  "verify",
  "verification",
  "report",
  "reports",
  "discover",
  "explore",
  "search",
  "messages",
  "notifications",
  "voice",
  "studio",
  "design",
  "onboarding",
  "u",
  "static",
  "assets",
  "cdn",
  "ceo",
  "founder",
];

const FOLD: Record<string, string> = {
  "0": "o",
  "1": "l",
  i: "l",
  "3": "e",
  "4": "a",
  "5": "s",
  "7": "t",
  "8": "b",
  "9": "g",
};

/** Lower-case username with underscores removed and confusable digits/letters folded together. */
export function skeleton(username: string): string {
  return [...username.toLowerCase().replace(/_/g, "")].map((c) => FOLD[c] ?? c).join("");
}

const RESERVED_SKELETONS = new Set(RESERVED.map(skeleton));
const BRAND = skeleton("veya");

/** True when this username may not be registered by an ordinary person. */
export function isReservedUsername(username: string): boolean {
  const s = skeleton(username);
  return RESERVED_SKELETONS.has(s) || s.includes(BRAND);
}
