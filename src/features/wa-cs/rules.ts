import { addDays, formatDate, formatIdr, formatTime, inPeriod, weekday } from "./dates";
import { handoffNeed, isEmergency, type HandoffNeed } from "./guard";
import { BOOKING_DAYS, personName, type Article, type Lang, type Period, type Service } from "./schema";
import { executeTool, type ToolContext } from "./tools";

/**
 * Deterministic agent. It takes over when no LLM key is set or when both
 * providers are down, and it uses exactly the same tools and database as the
 * LLM path, so a visitor can still ask, book and reach an admin.
 */

const has = (text: string, re: RegExp) => re.test(text);

const WEEKDAYS: [RegExp, number][] = [
  [/\b(minggu(?! depan)|ahad|sunday)\b/, 0],
  [/\b(senin|monday)\b/, 1],
  [/\b(selasa|tuesday)\b/, 2],
  [/\b(rabu|wednesday)\b/, 3],
  [/\b(kamis|thursday)\b/, 4],
  [/\b(jumat|jum'at|friday)\b/, 5],
  [/\b(sabtu|saturday)\b/, 6],
];
const MONTHS = [/^jan/, /^feb/, /^mar/, /^apr/, /^(mei|may)/, /^jun/, /^jul/, /^(agu|aug)/, /^sep/, /^(okt|oct)/, /^nov/, /^(des|dec)/];

export function parseDate(input: string, today: string): string | null {
  const t = input.toLowerCase();
  const iso = t.match(/\b(\d{4}-\d{2}-\d{2})\b/);
  if (iso) return iso[1]!;
  const dayMonth = t.match(/\b(\d{1,2})\s+([a-z]{3,9})\b/);
  if (dayMonth) {
    const month = MONTHS.findIndex((m) => m.test(dayMonth[2]!));
    const day = Number(dayMonth[1]);
    if (month >= 0 && day >= 1 && day <= 31) {
      const mmdd = `${String(month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
      const year = Number(today.slice(0, 4));
      // "2 Januari" said in December means next year.
      return `${year}-${mmdd}` >= today ? `${year}-${mmdd}` : `${year + 1}-${mmdd}`;
    }
  }
  if (/\b(lusa|day after tomorrow)\b/.test(t)) return addDays(today, 2);
  if (/\b(besok|bsk|tomorrow)\b/.test(t)) return addDays(today, 1);
  if (/\b(hari ini|today|sekarang)\b/.test(t)) return today;
  for (const [re, day] of WEEKDAYS) {
    if (re.test(t)) return addDays(today, (day - weekday(today) + 7) % 7 || 7);
  }
  return null;
}

export function parsePeriod(input: string): Period | null {
  const t = input.toLowerCase();
  if (/\b(pagi|morning)\b/.test(t)) return "morning";
  if (/\b(siang|sore|afternoon)\b/.test(t)) return "afternoon";
  if (/\b(malam|evening|night)\b/.test(t)) return "evening";
  return null;
}

export function parseTime(input: string): string | null {
  const t = input.toLowerCase();
  const m =
    t.match(/\b(?:jam|pukul|pkl|at)\s*(\d{1,2})(?:[.:](\d{2}))?\s*(pagi|siang|sore|malam|am|pm)?\b/) ??
    t.match(/\b(\d{1,2})[.:](\d{2})\s*(pagi|siang|sore|malam|am|pm)?(?!\d)/) ??
    t.match(/\b(\d{1,2})()\s*(am|pm)\b/);
  if (!m) return null;
  let h = Number(m[1]);
  const min = m[2] || "00";
  const suffix = m[3];
  if ((suffix === "pm" || suffix === "siang" || suffix === "sore" || suffix === "malam") && h < 11) h += 12;
  if (h > 23 || Number(min) > 59) return null;
  // The clinic opens at 08:00, so a bare "jam 3" can only mean 15:00.
  if (!suffix && h >= 1 && h <= 6) h += 12;
  return `${String(h).padStart(2, "0")}:${min}`;
}

const NAME_STOP = /\b(ada|ya|yah|kak|min|dong|untuk|buat|jam|besok|lusa|hari|tanggal|pagi|siang|sore|malam|slot|kosong|mau|bisa|please|for|on|at|tomorrow|is|are|and|dan|thanks|makasih)\b/i;

export function parseName(input: string, askedForName = false): string | null {
  const m = input.match(/\b(?:atas nama|a\.?n\.?|nama saya|namaku|under the name|name is|name of)\s*:?\s+([^,.!?\n]{2,60})/iu);
  let raw = m?.[1];
  if (!raw && askedForName && /^[\p{L}'’. -]{2,40}$/u.test(input.trim())) raw = input.trim();
  if (!raw) return null;
  const stop = raw.search(NAME_STOP);
  const name = (stop > 0 ? raw.slice(0, stop) : stop === 0 ? "" : raw).trim().split(/\s+/).slice(0, 4).join(" ");
  if (!personName.safeParse(name).success) return null;
  return name.replace(/(^|\s)\p{L}/gu, (c) => c.toUpperCase());
}

export function findService(input: string, services: Service[]): Service | null {
  const t = input.toLowerCase();
  let best: { service: Service; length: number } | null = null;
  for (const s of services) {
    for (const key of [s.nameId, s.nameEn, ...s.aliases]) {
      const k = key.toLowerCase();
      if (new RegExp(`(^|[^\\p{L}])${k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "u").test(t) && k.length > (best?.length ?? 0)) {
        best = { service: s, length: k.length };
      }
    }
  }
  return best?.service ?? null;
}

const INTENT = {
  booking: /\b(booking|book|reservasi|daftar(?! harga)|janji|appointment|schedule me|jadwalkan)\b/i,
  slots: /\b(slot|jadwal|kosong|tersedia|available|availability|free time)\b/i,
  price: /\b(harga\w*|biaya\w*|tarif|berapa(an)?|price\w*|cost|how much|layanan|services?)\b/i,
  hours: /\b(jam (buka|berapa|operasional)|buka|tutup|open|close|opening hours)\b/i,
  address: /\b(alamat|lokasi|di ?mana|address|location|where|parkir|parking)\b/i,
  payment: /\b(bayar|pembayaran|qris|transfer|debit|cash|pay|payment)\b/i,
  change: /\b(batal\w*|cancel\w*|reschedul\w*|ubah jadwal|ganti jadwal|pindah jadwal|pindah jam)\b/i,
  insurance: /\b(bpjs|asuransi|insurance)\b/i,
  discount: /\b(diskon|discount|promo|potongan|nego|gratis)\b/i,
  fasting: /\b(puasa|fasting|persiapan)\b/i,
  thanks: /\b(makasih|terima ?kasih|thanks|thank you)\b/i,
  greeting: /^\s*(halo|hai|hi|hello|pagi|siang|sore|malam|permisi|assalam\w*|selamat)\b/i,
};

export interface RulesInput {
  text: string;
  lang: Lang;
  today: string;
  services: Service[];
  articles: Article[];
  /** Customer messages since the last booking, oldest first, current message last. */
  openMessages: string[];
  /** The last thing the clinic said, to understand a bare name as an answer. */
  lastReply: string | null;
  knownName: string | null;
}

const ASK_NAME = { id: "atas nama siapa", en: "what name should I put" };

export function handoffReason(need: HandoffNeed, text: string, lang: Lang): string {
  const label = {
    clinical: { id: "Pertanyaan atau keluhan medis", en: "Medical question or symptom" },
    complaint: { id: "Komplain pelanggan", en: "Customer complaint" },
    human_request: { id: "Pelanggan minta bicara dengan admin", en: "Customer asked for a human" },
    promised: { id: "Perlu ditindaklanjuti admin", en: "Needs admin follow-up" },
  }[need][lang];
  const quote = text.length > 110 ? `${text.slice(0, 107)}...` : text;
  return `${label}: "${quote}"`;
}

export function handoffReply(need: HandoffNeed, text: string, lang: Lang): string {
  if (isEmergency(text)) {
    return lang === "id"
      ? "Kak, kalau kondisinya darurat tolong segera hubungi 119 atau ke IGD rumah sakit terdekat ya. Chat ini juga sudah saya teruskan ke admin."
      : "If this is an emergency, please call 119 or go to the nearest emergency room now. I've also passed this chat to our admin.";
  }
  const clinical = need === "clinical";
  if (lang === "id") {
    return clinical
      ? "Semoga lekas membaik ya kak. Soal kondisi medis saya tidak bisa menilai lewat chat, jadi saya teruskan ke admin kami. Mohon tunggu sebentar, admin akan lanjut di chat ini."
      : "Baik kak, saya teruskan ke admin kami ya. Mohon tunggu sebentar, admin akan lanjut di chat ini.";
  }
  return clinical
    ? "I hope you feel better soon. I can't assess medical conditions over chat, so I've passed this to our admin, who will continue here shortly."
    : "Of course, I've passed this to our admin. They will continue right here in a moment.";
}

export async function runRules(input: RulesInput, ctx: ToolContext): Promise<string> {
  const { text, lang, services, articles, today } = input;
  const id = lang === "id";
  const name = (s: Service) => (id ? s.nameId : s.nameEn);
  const article = (key: string) => {
    const a = articles.find((x) => x.id === key);
    return a ? (id ? a.bodyId : a.bodyEn) : "";
  };

  const need = handoffNeed(text) ?? (has(text, INTENT.change) ? "human_request" : null);
  if (need) {
    await executeTool("request_human_handoff", { reason: handoffReason(need, text, lang).slice(0, 200) }, ctx);
    return has(text, INTENT.change) ? `${article("pembatalan")} ${handoffReply(need, text, lang)}` : handoffReply(need, text, lang);
  }

  const askedForName = Boolean(input.lastReply?.toLowerCase().includes(ASK_NAME[lang].toLowerCase()));
  // A booking committed by a parallel message can push this one out of openMessages.
  const newestFirst = [text, ...[...input.openMessages].reverse()];
  const pick = <T>(fn: (s: string) => T | null): T | null => {
    for (const m of newestFirst) {
      const v = fn(m);
      if (v !== null) return v;
    }
    return null;
  };

  // "jam berapa" asks for a time, not a price.
  const asksPrice = has(text.replace(/\bjam berapa\b/gi, ""), INTENT.price);
  const bookingNow = has(text, INTENT.booking) || (has(text, INTENT.slots) && !asksPrice);
  const bookingOpen = input.openMessages.some((m) => has(m, INTENT.booking) || has(m, INTENT.slots));
  const answersBooking = askedForName || parseTime(text) !== null || parseDate(text, today) !== null || findService(text, services) !== null;
  const isQuestion = has(text, INTENT.price) || has(text, INTENT.hours) || has(text, INTENT.address) || has(text, INTENT.payment);

  if (bookingNow || (bookingOpen && answersBooking && !isQuestion)) {
    return bookingFlow();
  }

  const parts: string[] = [];
  if (has(text, INTENT.discount)) parts.push(article("promo"));
  if (has(text, INTENT.price)) {
    await executeTool("list_services_and_prices", {}, ctx);
    const s = findService(text, services);
    if (s) {
      parts.push(
        id
          ? `${name(s)} harganya ${formatIdr(s.priceIdr, lang)}, sekitar ${s.durationMin} menit ya kak. ${s.noteId}`
          : `${name(s)} is ${formatIdr(s.priceIdr, lang)} and takes about ${s.durationMin} minutes. ${s.noteEn}`,
      );
      await executeTool("update_lead_profile", { service_interest: name(s), urgency: "low", lead_score: 40 }, ctx);
    } else if (!has(text, INTENT.hours) || /\b(harga|layanan|price|service)/i.test(text)) {
      parts.push(`${id ? "Ini daftar layanan dan harganya kak:" : "Here are our services and prices:"}\n${services.map((x) => `• ${name(x)}: ${formatIdr(x.priceIdr, lang)}`).join("\n")}`);
    }
  }
  if (has(text, INTENT.hours)) parts.push(article("jam-buka"));
  if (has(text, INTENT.address)) parts.push(article("alamat"));
  if (has(text, INTENT.payment)) parts.push(article("pembayaran"));
  if (has(text, INTENT.insurance)) parts.push(article("asuransi"));
  if (has(text, INTENT.fasting)) parts.push(article("persiapan-lab"));
  if (parts.length > 0) {
    const greet = has(text, INTENT.greeting) ? (id ? "Halo kak! " : "Hello! ") : "";
    const close = has(text, INTENT.price) ? (id ? " Mau sekalian saya cekkan jadwalnya?" : " Shall I check the schedule for you?") : "";
    return `${greet}${parts.join(parts.some((p) => p.includes("\n")) ? "\n\n" : " ")}${close}`;
  }

  if (has(text, INTENT.thanks)) return id ? "Sama-sama kak, sehat selalu ya!" : "You're welcome, take care!";
  const service = findService(text, services);
  if (service) {
    await executeTool("list_services_and_prices", {}, ctx);
    return id
      ? `${name(service)} harganya ${formatIdr(service.priceIdr, lang)} kak. ${service.noteId} Mau booking untuk hari apa?`
      : `${name(service)} is ${formatIdr(service.priceIdr, lang)}. ${service.noteEn} Which day would you like to book?`;
  }
  if (has(text, INTENT.greeting)) {
    return id
      ? "Halo kak, selamat datang di Klinik Sehat Prima! Mau tanya harga, cek jadwal, atau langsung booking?"
      : "Hello, welcome to Klinik Sehat Prima! Would you like prices, the schedule, or to book a visit?";
  }
  return id
    ? "Maaf kak, saya belum menangkap maksudnya. Saya bisa bantu info harga, jam buka, alamat, cek jadwal, dan booking. Kalau perlu admin, bilang saja \"minta admin\" ya."
    : "Sorry, I didn't quite get that. I can help with prices, opening hours, our address, the schedule and bookings. If you'd rather talk to a person, just say \"talk to an admin\".";

  async function bookingFlow(): Promise<string> {
    const service = pick((m) => findService(m, services));
    const date = pick((m) => parseDate(m, today));
    // A time or part of the day only counts from the message that also set or followed the date.
    const time = parseTime(text) ?? (askedForName ? pick(parseTime) : null);
    const period = time ? null : pick(parsePeriod);
    const customer = parseName(text, askedForName) ?? pick((m) => parseName(m)) ?? input.knownName;

    if (service || customer || date) {
      await executeTool(
        "update_lead_profile",
        {
          name: customer,
          service_interest: service ? name(service) : null,
          urgency: date ? "high" : "medium",
          preferred_time: date ? `${formatDate(date, lang, "short")}${time ? `, ${formatTime(time, lang)}` : ""}` : null,
          lead_score: 40 + (service ? 15 : 0) + (date ? 20 : 0) + (customer ? 15 : 0),
        },
        ctx,
      );
    }
    if (!service) {
      return id
        ? `Siap kak, mau booking layanan apa? Yang tersedia: ${services.map(name).join(", ")}.`
        : `Sure, which service would you like? We offer: ${services.map(name).join(", ")}.`;
    }
    if (!date) return id ? `Siap kak, ${name(service)} untuk hari apa ya? Booking dibuka besok sampai 5 hari ke depan.` : `Sure, which day for ${name(service)}? Bookings are open from tomorrow up to 5 days ahead.`;
    if (date <= today || date > addDays(today, BOOKING_DAYS)) return `${article("booking")} ${id ? "Mau pilih tanggal lain, kak?" : "Would another date work?"}`;

    const day = formatDate(date, lang);
    if (time && customer) {
      const r = await executeTool("create_booking", { service_id: service.id, date, time, customer_name: customer }, ctx);
      if (r.ok) {
        const code = String(r.booking_code);
        const price = formatIdr(Number(r.price_idr), lang);
        if (r.already_booked) return id ? `Booking itu sudah tercatat kak, kodenya ${code}. Tidak perlu booking ulang ya.` : `That booking is already in our system, code ${code}. No need to book again.`;
        return id
          ? `Booking berhasil ya kak ${customer}!\n${name(service)}, ${day} jam ${formatTime(time, lang)}\nBiaya ${price}, bayar di klinik\nKode booking: ${code}\nMohon datang 10 menit lebih awal.`
          : `You're booked, ${customer}!\n${name(service)}, ${day} at ${formatTime(time, lang)}\n${price}, pay at the clinic\nBooking code: ${code}\nPlease arrive 10 minutes early.`;
      }
      const free = Array.isArray(r.available_times) ? (r.available_times as string[]) : [];
      const why = r.error === "slot_taken" ? (id ? `sudah penuh` : `is already full`) : id ? `tidak ada di jadwal` : `is not on the schedule`;
      if (free.length === 0) return id ? `Maaf kak, jadwal ${day} jam ${formatTime(time, lang)} ${why}. Mau coba hari lain?` : `Sorry, ${formatTime(time, lang)} on ${day} ${why}. Would another day work?`;
      return id
        ? `Maaf kak, ${day} jam ${formatTime(time, lang)} ${why}. Yang masih kosong: ${free.map((t) => formatTime(t, lang)).join(", ")}. Mau pilih yang mana?`
        : `Sorry, ${formatTime(time, lang)} on ${day} ${why}. Still free: ${free.join(", ")}. Which one would you like?`;
    }

    const r = await executeTool("check_available_slots", { service_id: service.id, date, period }, ctx);
    const free = (r.available_times as string[] | undefined) ?? [];
    const others = (r.other_available_times as string[] | undefined) ?? [];
    if (time) {
      if (free.includes(time) && inPeriod(time, period)) {
        ctx.offer = null;
        return id ? `Jam ${formatTime(time, lang)} masih kosong kak. Booking-nya ${ASK_NAME.id} ya?` : `${formatTime(time, lang)} is free. ${ASK_NAME.en.replace(/^w/, "W")} on the booking?`;
      }
      return id
        ? `Maaf kak, jam ${formatTime(time, lang)} tidak tersedia. Yang masih kosong ${day}: ${free.map((t) => formatTime(t, lang)).join(", ") || "tidak ada"}. Mau pilih yang mana?`
        : `Sorry, ${formatTime(time, lang)} is not available. Still free on ${day}: ${free.join(", ") || "none"}. Which one would you like?`;
    }
    const times = free.length ? free : others;
    if (times.length === 0) return id ? `Maaf kak, ${day} sudah penuh. Mau coba hari lain?` : `Sorry, ${day} is fully booked. Would another day work?`;
    const hello = customer ? (id ? `Ada kak ${customer}! ` : `Yes, ${customer}! `) : "";
    return id
      ? `${hello}Slot ${name(service)} yang kosong ${day}: jam ${times.map((t) => formatTime(t, lang)).join(", ")}. Mau pilih jam berapa?`
      : `${hello}Free ${name(service)} times on ${day}: ${times.join(", ")}. Which one works for you?`;
  }
}
