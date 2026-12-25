import type { Business } from "./businesses";
import type { Lang, Period } from "./schema";

/** All dates are calendar days in the business's own time zone, as YYYY-MM-DD strings. */
export function localToday(timeZone: string, now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

export function addDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function weekday(iso: string): number {
  return new Date(`${iso}T00:00:00Z`).getUTCDay();
}

export function formatDate(iso: string, lang: Lang, style: "long" | "short" = "long"): string {
  return new Intl.DateTimeFormat(lang === "id" ? "id-ID" : "en-GB", {
    timeZone: "UTC",
    weekday: style === "long" ? "long" : "short",
    day: "numeric",
    month: style === "long" ? "long" : "short",
  }).format(new Date(`${iso}T00:00:00Z`));
}

export function formatTime(time: string, lang: Lang, clock: Business["clock"]): string {
  if (lang === "id") return time.replace(":", ".");
  if (clock === 24) return time;
  const h = Number(time.slice(0, 2));
  return `${h % 12 || 12}${time.slice(2)} ${h < 12 ? "am" : "pm"}`;
}

/** Whole units: neither price list uses cents. */
export function formatMoney(amount: number, lang: Lang, currency: Business["currency"]): string {
  if (currency === "AUD") return `$${amount.toLocaleString("en-AU")}`;
  return lang === "id" ? `Rp${amount.toLocaleString("id-ID")}` : `IDR ${amount.toLocaleString("en-US")}`;
}

export function inPeriod(time: string, period: Period | null | undefined): boolean {
  if (!period) return true;
  const h = Number(time.slice(0, 2));
  if (period === "morning") return h < 12;
  if (period === "afternoon") return h >= 12 && h < 17;
  return h >= 17;
}
