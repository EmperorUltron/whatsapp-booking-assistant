import type { Lang, Period } from "./schema";

/** All dates are clinic-local (WIB) calendar days as YYYY-MM-DD strings. */
const wib = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta", year: "numeric", month: "2-digit", day: "2-digit" });

export function jakartaToday(now: Date = new Date()): string {
  return wib.format(now);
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

export function formatTime(time: string, lang: Lang): string {
  return lang === "id" ? time.replace(":", ".") : time;
}

export function formatIdr(amount: number, lang: Lang): string {
  return lang === "id" ? `Rp${amount.toLocaleString("id-ID")}` : `IDR ${amount.toLocaleString("en-US")}`;
}

export function inPeriod(time: string, period: Period | null | undefined): boolean {
  if (!period) return true;
  const h = Number(time.slice(0, 2));
  if (period === "morning") return h < 12;
  if (period === "afternoon") return h >= 12 && h < 17;
  return h >= 17;
}
