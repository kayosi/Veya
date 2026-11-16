import type { Metadata } from "next";
import { VoiceStudio } from "@/components/voice/VoiceStudio";

export const metadata: Metadata = {
  title: "Musical voice",
  description:
    "Record your voice, hear it back, and optionally make it musical — without losing what you said.",
};

export default function VoicePage() {
  return <VoiceStudio />;
}
