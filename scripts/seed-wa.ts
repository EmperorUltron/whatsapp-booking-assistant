import { closePool } from "@/lib/core/db";
import { seedWa } from "@/features/wa-cs/seed";

async function main() {
  if (!process.env.DATABASE_URL) {
    console.warn("DATABASE_URL is not set: skipping seed.");
    return;
  }
  const r = await seedWa();
  console.log(`wa_* migration applied. Seeded ${r.services} services and ${r.articles} articles. Slots are created per visitor.`);
}

main()
  .catch((err) => {
    console.error("Seed failed:", err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => closePool());
