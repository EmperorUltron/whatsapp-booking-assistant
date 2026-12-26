import type { Metadata } from "next";
import { WaDemo } from "@/features/wa-cs/ui/wa-demo";

export const metadata: Metadata = {
  title: "WhatsApp AI customer service demo: answers, bookings, human takeover",
  description:
    "A WhatsApp-style assistant that answers from database prices, books without double bookings, and goes quiet when a person takes over. Fictional clinic, all data made up.",
};

/** Same demo, opened in English: a link to send to people who do not read Indonesian. */
export default function EnglishHome() {
  return <WaDemo initialLang="en" turnstileSiteKey={process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY || undefined} />;
}
