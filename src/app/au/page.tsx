import type { Metadata } from "next";
import { WaDemo } from "@/features/wa-cs/ui/wa-demo";

export const metadata: Metadata = {
  title: "WhatsApp assistant demo for a Sydney plumber: prices, bookings, urgent jobs",
  description:
    "Answers price questions after hours, books a plumber without double bookings, and passes burst pipes and gas smells to a person. Fictional business, all data made up.",
};

/** The Australian example: same agent and code as the clinic, different catalog, calendar and safety rules. */
export default function AustralianHome() {
  return <WaDemo businessId="plumber-au" turnstileSiteKey={process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY || undefined} />;
}
