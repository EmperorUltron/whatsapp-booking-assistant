import type { Lang } from "./schema";

/**
 * The fictional businesses this demo can play. Facts only, safe to import from
 * client code. Wording and safety rules live in playbooks.ts, interface texts in ui/i18n.ts.
 */

export type BusinessId = "klinik" | "plumber-au";

export interface Business {
  id: BusinessId;
  name: string;
  /** Page that opens this example. */
  path: string;
  /** The first one is the default; anything else a client asks for falls back to it. */
  langs: readonly [Lang, ...Lang[]];
  /** Decides which day "tomorrow" is, daylight saving included. */
  timeZone: string;
  currency: "IDR" | "AUD";
  /** How times are written in English. Indonesian is always 24-hour. */
  clock: 12 | 24;
  codePrefix: string;
  /** Teams with their own calendar. Services that share one cannot be booked at the same time. */
  resources: readonly [string, ...string[]];
  slotTimes: readonly string[];
  /** Set when staff go to the customer: a booking then needs an address in one of these suburbs and a phone number. */
  visit?: { suburbs: readonly string[] };
}

export const BUSINESSES: Record<BusinessId, Business> = {
  klinik: {
    id: "klinik",
    name: "Klinik Sehat Prima",
    path: "/",
    langs: ["id", "en"],
    timeZone: "Asia/Jakarta",
    currency: "IDR",
    clock: 24,
    codePrefix: "KSP",
    resources: ["gigi", "umum", "fisio"],
    slotTimes: ["08:00", "09:00", "10:00", "13:00", "15:00", "18:00"],
  },
  "plumber-au": {
    id: "plumber-au",
    name: "Paperbark Lane Plumbing",
    path: "/au",
    langs: ["en"],
    timeZone: "Australia/Sydney",
    currency: "AUD",
    clock: 12,
    codePrefix: "PLP",
    resources: ["drains", "gas"],
    slotTimes: ["07:00", "09:00", "11:00", "13:00", "15:00"],
    visit: {
      suburbs: ["Annandale", "Ashfield", "Balmain", "Camperdown", "Croydon", "Dulwich Hill", "Enmore", "Haberfield", "Leichhardt", "Lewisham", "Lilyfield", "Marrickville", "Newtown", "Petersham", "Rozelle", "St Peters", "Stanmore", "Strathfield", "Summer Hill"],
    },
  },
};

export const DEFAULT_BUSINESS: BusinessId = "klinik";

export const isBusinessId = (id: string): id is BusinessId => Object.hasOwn(BUSINESSES, id);

export const speaks = (b: Business, lang: Lang): Lang => (b.langs.includes(lang) ? lang : b.langs[0]);
