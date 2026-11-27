import "@fontsource-variable/inter";
import "@fontsource-variable/manrope";
import "@/styles/tokens.css";
import "@/styles/theme.css";
import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";
import type { ReactNode } from "react";
import { AppShell } from "@/components/AppShell";
import {
  ChatIcon,
  CompassIcon,
  HomeIcon,
  MicIcon,
  SearchIcon,
  SparkIcon,
  UserIcon,
} from "@/components/Icons";
import type { NavItem } from "@/components/Nav";
import { CallPanel } from "@/components/talk/CallPanel";
import { AuthProvider } from "@/lib/auth";
import { CallProvider } from "@/lib/call";
import { NotificationsProvider } from "@/lib/notifications";
import { RealtimeProvider } from "@/lib/realtime";
import { THEME_INIT_SCRIPT } from "@/lib/theme";

export const metadata: Metadata = {
  title: { default: "VEYA — Your voice. Your world.", template: "%s · VEYA" },
  description:
    "VEYA is a global social network for meeting people, talking naturally and expressing yourself.",
  applicationName: "VEYA",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  colorScheme: "light dark",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#F7F7FC" },
    { media: "(prefers-color-scheme: dark)", color: "#17182B" },
  ],
};

// Only routes that exist. Meet / Talk / Express appear here as their milestones ship.
const NAV: readonly NavItem[] = [
  { href: "/", label: "Home", icon: <HomeIcon /> },
  { href: "/meet", label: "Meet", icon: <CompassIcon /> },
  { href: "/talk", label: "Talk", icon: <ChatIcon /> },
  { href: "/express", label: "Express", icon: <SparkIcon /> },
  { href: "/explore", label: "Explore", icon: <SearchIcon /> },
  { href: "/voice", label: "Studio", icon: <MicIcon /> },
  { href: "/settings", label: "You", icon: <UserIcon /> },
];

export default async function RootLayout({ children }: { children: ReactNode }) {
  // Reading the request headers makes every page render per request, which is what lets the CSP nonce reach scripts.
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        {/* Applies a saved theme before first paint to avoid a flash. */}
        {/* biome-ignore lint/security/noDangerouslySetInnerHtml: constant string, no user input (see lib/theme.ts) */}
        <script nonce={nonce} dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body>
        <AuthProvider>
          <RealtimeProvider>
            <NotificationsProvider>
              <CallProvider>
                <AppShell nav={NAV}>{children}</AppShell>
                <CallPanel />
              </CallProvider>
            </NotificationsProvider>
          </RealtimeProvider>
        </AuthProvider>
      </body>
    </html>
  );
}
