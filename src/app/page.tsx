import { WaDemo } from "@/features/wa-cs/ui/wa-demo";

export default function Home() {
  return <WaDemo turnstileSiteKey={process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY || undefined} />;
}
