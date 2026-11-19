import { PASSWORD_MAX, PASSWORD_MIN } from "@veya/shared";

/** Small, deliberately boring: length first, no composition rules (NIST SP 800-63B). */
const COMMON = new Set(
  `password password1 password123 passw0rd p@ssword p@ssw0rd 1234567890 12345678910 123456789012 qwertyuiop qwerty123456
  qwertyuiop123 iloveyou123 iloveyou1234 letmein123 letmein1234 welcome123 welcome1234 admin12345 administrator
  abc1234567 abcdefghij 1q2w3e4r5t 1qaz2wsx3edc qazwsxedc123 asdfghjkl123 zxcvbnm1234 football123 baseball123
  monkey12345 dragon12345 sunshine123 princess123 trustno1234 changeme123 changemenow veya12345 veyaveyaveya
  0123456789 9876543210 1111111111 0000000000 aaaaaaaaaa master12345 superman123 starwars123 michael1234 jennifer123`.split(
    /\s+/,
  ),
);

export interface PasswordContext {
  email?: string;
  username?: string;
  displayName?: string;
}

/** Returns a human message when the password is too weak, otherwise null. */
export function passwordProblem(password: string, ctx: PasswordContext = {}): string | null {
  if ([...password].length < PASSWORD_MIN) return `Use at least ${PASSWORD_MIN} characters.`;
  if (password.length > PASSWORD_MAX) return `Use at most ${PASSWORD_MAX} characters.`;
  const lower = password.toLowerCase();
  if (COMMON.has(lower)) return "That password is too common. Try a few unrelated words.";
  if (/^(.)\1+$/.test(password)) return "That password is too repetitive.";
  if (new Set(lower).size < 5) return "Use a password with more variety.";
  const local = ctx.email?.split("@")[0]?.toLowerCase();
  for (const part of [local, ctx.username?.toLowerCase()]) {
    if (part && part.length >= 4 && lower.includes(part)) {
      return "Don't include your email name or username in your password.";
    }
  }
  return null;
}
