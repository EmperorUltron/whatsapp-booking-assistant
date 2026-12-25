import type { PoolClient } from "pg";
import { z } from "zod";
import { withTransaction } from "@/lib/core/db";
import articlesJson from "../../../seed/wa-cs/articles.json";
import plumberArticlesJson from "../../../seed/wa-cs/plumber-au/articles.json";
import plumberServicesJson from "../../../seed/wa-cs/plumber-au/services.json";
import servicesJson from "../../../seed/wa-cs/services.json";
import { BUSINESSES, type Business, type BusinessId } from "./businesses";
import { addDays } from "./dates";
import { migrateWa } from "./migration";
import { BOOKING_DAYS, type Resource } from "./schema";

const serviceRow = z.strictObject({
  id: z.string().regex(/^[a-z0-9-]+$/),
  resource: z.string(),
  name_id: z.string(),
  name_en: z.string(),
  price_idr: z.number().int().positive(),
  duration_min: z.number().int().positive(),
  note_id: z.string(),
  note_en: z.string(),
  aliases: z.array(z.string()),
});
const articleRow = z.strictObject({
  id: z.string(),
  title_id: z.string(),
  title_en: z.string(),
  body_id: z.string(),
  body_en: z.string(),
});

/** An English-only business has one text per field; the bilingual columns both get it. */
const englishServiceRow = z
  .strictObject({ id: serviceRow.shape.id, resource: z.string(), name: z.string(), price: z.number().int().positive(), duration_min: z.number().int().positive(), note: z.string(), aliases: z.array(z.string()) })
  .transform(({ name, note, price, ...s }): z.infer<typeof serviceRow> => ({ ...s, name_id: name, name_en: name, note_id: note, note_en: note, price_idr: price }));
const englishArticleRow = z
  .strictObject({ id: z.string(), title: z.string(), body: z.string() })
  .transform(({ id, title, body }): z.infer<typeof articleRow> => ({ id, title_id: title, title_en: title, body_id: body, body_en: body }));

const catalogs = (): Record<BusinessId, { services: z.infer<typeof serviceRow>[]; articles: z.infer<typeof articleRow>[] }> => ({
  klinik: { services: z.array(serviceRow).parse(servicesJson), articles: z.array(articleRow).parse(articlesJson) },
  "plumber-au": { services: z.array(englishServiceRow).parse(plumberServicesJson), articles: z.array(englishArticleRow).parse(plumberArticlesJson) },
});

/** Catalog and articles are shared, read-only reference data. Upserts, so re-running is safe. */
export async function seedWa(): Promise<{ services: number; articles: number }> {
  await migrateWa();
  const seeded = { services: 0, articles: 0 };
  await withTransaction(async (c) => {
    for (const [id, { services, articles }] of Object.entries(catalogs()) as [BusinessId, ReturnType<typeof catalogs>[BusinessId]][]) {
      const stray = services.find((s) => !BUSINESSES[id].resources.includes(s.resource));
      if (stray) throw new Error(`Service ${stray.id} uses "${stray.resource}", which ${id} does not have`);
      await seedCatalog(c, id, services, articles);
      seeded.services += services.length;
      seeded.articles += articles.length;
    }
  });
  return seeded;
}

async function seedCatalog(c: PoolClient, businessId: BusinessId, services: z.infer<typeof serviceRow>[], articles: z.infer<typeof articleRow>[]): Promise<void> {
  for (const [i, s] of services.entries()) {
    await c.query(
      `INSERT INTO wa_services (id, resource, name_id, name_en, price_idr, duration_min, note_id, note_en, aliases, sort, business_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       ON CONFLICT (id) DO UPDATE SET resource=EXCLUDED.resource, name_id=EXCLUDED.name_id, name_en=EXCLUDED.name_en,
         price_idr=EXCLUDED.price_idr, duration_min=EXCLUDED.duration_min, note_id=EXCLUDED.note_id,
         note_en=EXCLUDED.note_en, aliases=EXCLUDED.aliases, sort=EXCLUDED.sort, business_id=EXCLUDED.business_id`,
      [s.id, s.resource, s.name_id, s.name_en, s.price_idr, s.duration_min, s.note_id, s.note_en, s.aliases, i, businessId],
    );
  }
  for (const [i, a] of articles.entries()) {
    await c.query(
      `INSERT INTO wa_articles (id, title_id, title_en, body_id, body_en, sort, business_id) VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (id) DO UPDATE SET title_id=EXCLUDED.title_id, title_en=EXCLUDED.title_en,
         body_id=EXCLUDED.body_id, body_en=EXCLUDED.body_en, sort=EXCLUDED.sort, business_id=EXCLUDED.business_id`,
      [a.id, a.title_id, a.title_en, a.body_id, a.body_en, i, businessId],
    );
  }
}

/** Slots already taken by "other customers", by days from today. Tomorrow 09:00 is always full for the dentist and the drains team. */
const TAKEN: Record<Resource, Record<number, readonly string[]>> = {
  gigi: { 1: ["09:00", "18:00"], 2: ["08:00", "13:00"], 3: ["10:00"], 4: ["09:00", "15:00"], 5: ["13:00"] },
  umum: { 1: ["08:00"], 2: ["10:00", "18:00"], 3: ["09:00"], 4: ["13:00"], 5: ["08:00"] },
  fisio: { 1: ["10:00"], 2: ["15:00"], 3: ["08:00", "13:00"], 4: ["18:00"], 5: ["09:00"] },
  drains: { 1: ["09:00", "15:00"], 2: ["07:00", "13:00"], 3: ["11:00"], 4: ["07:00", "09:00"], 5: ["15:00"] },
  gas: { 1: ["07:00"], 2: ["11:00", "15:00"], 3: ["09:00"], 4: ["13:00"], 5: ["07:00"] },
};

/**
 * Fills the next 5 days for one guest session, relative to today. Existing
 * slots are kept, so a visitor who returns the next day only gets the new day.
 */
export async function ensureSlots(client: PoolClient, guestSessionId: string, business: Business, today: string): Promise<void> {
  const resources: string[] = [];
  const dates: string[] = [];
  const times: string[] = [];
  const statuses: string[] = [];
  for (const resource of business.resources) {
    for (let d = 1; d <= BOOKING_DAYS; d++) {
      for (const time of business.slotTimes) {
        resources.push(resource);
        dates.push(addDays(today, d));
        times.push(time);
        statuses.push(TAKEN[resource]?.[d]?.includes(time) ? "booked" : "available");
      }
    }
  }
  await client.query(
    `INSERT INTO wa_slots (guest_session_id, resource, slot_date, slot_time, status)
     SELECT $1, r, d, t, s FROM unnest($2::text[], $3::date[], $4::text[], $5::text[]) AS x(r, d, t, s)
     ON CONFLICT (guest_session_id, resource, slot_date, slot_time) DO NOTHING`,
    [guestSessionId, resources, dates, times, statuses],
  );
}
