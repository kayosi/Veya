import type { Metadata } from "next";
import { ProfileView } from "@/components/identity/ProfileView";

// Profiles are personal data behind visibility rules enforced by the API, so they are rendered client-side
// with the viewer's session and are not indexed.
export const metadata: Metadata = { title: "Profile", robots: { index: false } };

export default async function Page({ params }: { params: Promise<{ username: string }> }) {
  const { username } = await params;
  return <ProfileView username={decodeURIComponent(username).toLowerCase()} />;
}
