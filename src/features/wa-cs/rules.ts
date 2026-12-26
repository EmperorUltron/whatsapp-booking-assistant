import type { BusinessId } from "./businesses";
import { addDays, formatDate, formatMoney, formatTime, inPeriod, weekday } from "./dates";
import { asksIfBot, emergencyReply, handoffNeed, straightQuotes, withoutContact, type HandoffNeed } from "./guard";
import { copyFor, PLAYBOOKS, type Topic } from "./playbooks";
import { BOOKING_DAYS, personName, type Article, type Lang, type Period, type Service } from "./schema";
import { executeTool, priceKey, type ToolContext } from "./tools";
import { onlyFiller, readVisitDetails, type VisitDetails } from "./visit";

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
// "10 jangan" and "11 sepertinya" are not dates.
const MONTHS = [/^jan(?!g)/, /^feb/, /^mar/, /^apr/, /^(mei|may)/, /^jun/, /^jul/, /^(agu|aug)/, /^sep(?!er)/, /^(okt|oct)/, /^nov/, /^(des|dec)/];

/** The rest of an address: "3/12" + " Smith St", "7" + " King Street". */
const STREET =
  "(\\s+(?!(near|at|on|in|by|for|to|from|and|please|under|before|after|around|off)\\b)[a-z']+){1,3}\\s+(st|street|rd|road|ave|avenue|dr|drive|ln|lane|pl|place|cres|crescent|pde|parade|hwy|highway|ct|court|tce|terrace)\\b";
const SLASHED_DATE = new RegExp(
  `(?<!\\b(?:unit|apt|apartment|flat|shop|suite|lot|no|number)\\.?\\s*)(?<![\\d/])\\b(?!24/7\\b)(\\d{1,2})/(\\d{1,2})\\b(?!\\s*("|-?inch|in\\b|mm\\b|an? hour|hour|hari|jam|price)|${STREET})`,
);

/**
 * "at 10", but not the house number in "at 7 Smith St": something that ends the phrase or a word
 * that is not a street has to follow. When in doubt the hour is not read and the free times are offered.
 */
const hourAfter = (lead: string, flags = "") =>
  new RegExp(
    `\\b(?:${lead})\\s*(\\d{1,2})(?!\\d|\\s*[/:]|\\.\\d|,?${STREET})(?=\\s*(?:$|[.,!?;)]|-(?!\\s*\\d))|\\s+(?:o'?clock|sharp|please|pls|thanks|thx|cheers|ta|ok|mate|instead|one|then|today|tonight|tomorrow|besok|lusa|on|for|untuk|under|atas|with|in|or|and|if|as|to|because|would|will|can|could|is|it|this|that|works?|suits?|my|i|we|name|ya|kak|(?:mon|tues?|wednes|thurs?|fri|satur|sun)day|morning|afternoon|arvo)\\b)`,
    flags,
  );
const BARE_HOUR = hourAfter("at");
const ANY_HOUR = new RegExp(`(?<![\\d/:.])\\b(\\d{1,2})\\b(?!\\s*[/:]|\\.\\d|,?${STREET})`, "gi");

export function parseDate(input: string, today: string): string | null {
  const t = input.toLowerCase();
  const iso = t.match(/\b(\d{4}-\d{2}-\d{2})\b/);
  if (iso) return iso[1]!;
  const dayMonth = t.match(/\b(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]{3,9})\b/);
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
  // Day first in both countries. "24/7", "1/2 inch" and "3/12 Smith St" are not dates.
  const slashed = t.match(SLASHED_DATE);
  if (slashed && Number(slashed[1]) >= 1 && Number(slashed[1]) <= 31 && Number(slashed[2]) >= 1 && Number(slashed[2]) <= 12) {
    const mmdd = `${slashed[2]!.padStart(2, "0")}-${slashed[1]!.padStart(2, "0")}`;
    const year = Number(today.slice(0, 4));
    return `${year}-${mmdd}` >= today ? `${year}-${mmdd}` : `${year + 1}-${mmdd}`;
  }
  if (/\b(hari ini|today|sekarang)\b/.test(t)) return today;
  for (const [re, day] of WEEKDAYS) {
    if (re.test(t)) return addDays(today, (day - weekday(today) + 7) % 7 || 7);
  }
  return null;
}

export function parsePeriod(input: string): Period | null {
  const t = input.toLowerCase();
  if (/\b(pagi|morning)\b/.test(t)) return "morning";
  if (/\b(siang|sore|afternoon|arvo)\b/.test(t)) return "afternoon";
  if (/\b(malam|evening|night)\b/.test(t)) return "evening";
  return null;
}

export function parseTime(input: string): string | null {
  const t = input.toLowerCase();
  const m =
    t.match(/\b(?:jam|pukul|pkl)\s*(\d{1,2})(?:[.:](\d{2}))?\s*(pagi|siang|sore|malam|am|pm)?\b/) ??
    t.match(/\b(\d{1,2})[.:](\d{2})\s*(pagi|siang|sore|malam|am|pm)?(?!\d)/) ??
    t.match(/\b(\d{1,2})()\s*(am|pm)\b/) ??
    t.match(BARE_HOUR);
  if (!m) return null;
  let h = Number(m[1]);
  const min = m[2] || "00";
  const suffix = m[3];
  // "jam 11 siang" is 11:00, but 11pm is 23:00.
  if ((suffix === "siang" && h < 11) || ((suffix === "pm" || suffix === "sore" || suffix === "malam") && h < 12)) h += 12;
  if (suffix === "am" && h === 12) h = 0;
  if (h > 23 || Number(min) > 59) return null;
  // No business here opens before 07:00, so a bare "jam 3" can only mean 15:00.
  if (!suffix && h >= 1 && h <= 6) h += 12;
  return `${String(h).padStart(2, "0")}:${min}`;
}

const NAME_STOP = /\b(ada|ya|yah|kak|dong|aja|cheers|untuk|buat|jam|besok|lusa|hari|tanggal|pagi|siang|sore|malam|slot|kosong|mau|bisa|please|for|on|at|tomorrow|is|are|and|from|here|thanks|makasih|but|if|or|unless|only|because|tapi|kalau|kalo|jangan|asal)\b/i;

/**
 * Common replies to "what name?" that are not one, so the question is asked again. The list only
 * saves a step: anything else that might not be a name is read back before it is booked.
 */
const NOT_A_NAME =
  /\b(something|else|another|no|not|maybe|later|after|before|skip|christmas|tbc|tba|pending|gajadi|lain|ok|okay|oke|siap|yes|yep|yeah|sure|thanks?|sorry|great|perfect|good|worries|correct|confirm\w*|right|ahead|wait|hang|hold|let|ask|check|change|hello|hi|hey|mate|book|works|need|want|what|why|how|when|which|where|that|the|same|leaking|blocked|tap|drain|toilet|sink|plumber|tidak|gak|berapa|betul|benar|sip|lanjut|bukan|salah|tapi|tanya|tunggu|sebentar|dulu|nanti|suami|istri|terima|kasih|makasih)\b/i;
/** "the name is wrong", "namanya bukan Budi": about the name, not the name itself. */
const ABOUT_THE_NAME = /^(not|wrong|incorrect|a typo|spel(t|led)|keliru|right|correct|fine|good|ok(ay)?|bukan|salah|sudah|udah|benar|betul)\b/i;
/** The only thing that turns a read-back into a booking: a yes with nothing else in it. */
const PLAIN_YES =
  /^\s*(?:(?:yes|yep|yeah|yup|y|ok(?:ay)?|sure|correct|confirm(?:ed)?|right|perfect|great|good|sounds good|looks good|all good|go ahead|book it(?: in)?|go for it|please|pls|please do|it is|and book(?: it)?|that(?:'?s| is) (?:right|correct|me|it|fine|great|good|perfect|my name)|that works|(?:the|that) name(?: is|'?s) (?:right|correct|fine)|nama(?:nya)? (?:sudah |udah )?(?:benar|betul)|👍|ya|yah|iya|oke|boleh|betul|benar|sip|siap|lanjut|thanks|thank you|cheers|ta|mate|kak|makasih|terima ?kasih)(?:[\s,.!]+|$))+$/i;
const ONLY_THANKS = /^\s*(?:(?:thanks|thank you|cheers|ta|mate|kak|makasih|terima ?kasih)(?:[\s,.!]+|$))+$/i;
/** The question that reads a name back. Group 1 is the name. */
const CONFIRM_NAME = /(?:under the name|atas nama) "([^"]+)"/;

const YES_OR_NO = /^((yes|yep|yeah|sure|ok(ay)?|oke|ya|iya|no|nope|nah|bukan|salah|please|but)[, ]+)+/i;
const NAME_LEAD = /^((you can )?(put|book)( it)?( (under|for))?|make it|change (it|that|the name) to|(mau )?ganti( nama)?( jadi| ke)|use|under|for|buat|just|it'?s( for)?|it is|this is|i'?m|i am|call me|((my|the) )?name( is|'s)|under the name( of)?|atas nama|a\.n\.?|an\.?|nama saya|namanya|namaku|saya|dengan)\s*:?\s+/i;

const CLOSERS = /([\s,.!]+(please|pls|thanks|thank you|cheers|mate|kak|ya|makasih|terima ?kasih))*[\s,.!]*$/i;

/** What is left of a reply without "yes", "my name is" and "thanks". */
function bareAnswer(text: string): { rest: string; hadLead: boolean } {
  const said = straightQuotes(text).trim().replace(YES_OR_NO, "");
  const rest = said.replace(NAME_LEAD, "");
  return { rest: rest.replace(CLOSERS, ""), hadLead: rest !== said };
}

/**
 * "It's Karen" and "Dave Smith" are clearly names. A lone "Perfect" or "dave" is not, and neither is a
 * reply with anything left over: "It's Karen, one sec" or "Dave is the wrong name".
 */
function isClearlyName(text: string, name: string): boolean {
  const { rest, hadLead } = bareAnswer(text);
  return rest === name && (hadLead || name.includes(" "));
}

/** In Indonesian "an Budi" is short for "a.n. Budi"; in English "an" is an article. */
export function parseName(input: string, askedForName = false, lang: Lang = "en"): string | null {
  const text = straightQuotes(input);
  const stops = lang === "id" ? new RegExp(`${NAME_STOP.source}|\\b(dan|min)\\b`, "i") : NAME_STOP;
  const m =
    text.match(/\b(?:atas nama|a\.n\.?|an\.|nama saya|namaku|namanya|under the name|name is|name's|name of)\s*:?\s+([^,.!?\n]{2,60})/iu) ??
    (lang === "id" ? text.match(/\ban\s+([^,.!?\n]{2,60})/iu) : null);
  let raw = m?.[1];
  if (!raw && askedForName) {
    const answer = text
      .trim()
      .replace(YES_OR_NO, "")
      .replace(NAME_LEAD, "")
      .replace(/(,.*|[.!]+)$/, "");
    const stop = answer.search(stops);
    const first = (stop < 0 ? answer : answer.slice(0, stop)).trim();
    if (!YES_ONLY.test(first) && !NOT_A_NAME.test(first) && first.split(/\s+/).length <= 4 && /^[\p{L}'. -]{2,40}$/u.test(first)) raw = first;
  }
  if (!raw) return null;
  const stop = raw.search(stops);
  const name = (stop > 0 ? raw.slice(0, stop) : stop === 0 ? "" : raw).trim().split(/\s+/).slice(0, 4).join(" ");
  if (ABOUT_THE_NAME.test(name) || !personName.safeParse(name).success) return null;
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
  slots: /\b(slot|jadwal|kosong|tersedia|available|availability|free times?|times are free)\b/i,
  price: /\b(harga\w*|biaya\w*|tarif|berapa(an)?|price\w*|rates|cost|how much|layanan|services?)\b/i,
  hours: /^\s*hours\b|\b(jam (buka|berapa|operasional)|buka|tutup|open|close|(opening|business|trading|your|what) hours|(opening|closing) times?)\b/i,
  address: /\b(alamat|lokasi|di ?mana|address|location|where|parkir|parking)\b/i,
  payment: /\b(bayar|pembayaran|qris|transfer|debit|cash|pay|payment)\b/i,
  change: /\b(batal\w*|cancel\w*|reschedul\w*|ubah jadwal|ganti jadwal|pindah jadwal|pindah jam|wrong (?:address|suburb|number)|(?:address|suburb|number) (?:is|was) wrong)\b/i,
  discount: /\b(diskon|discount|promo|potongan|nego|gratis)\b/i,
  thanks: /\b(makasih|terima ?kasih|thanks|thank you|cheers|ta)\b/i,
  greeting: /^\s*(halo|hai|hi|hello|hey|g'?day|pagi|siang|sore|malam|permisi|assalam\w*|selamat)\b/i,
};

export interface RulesInput {
  text: string;
  lang: Lang;
  today: string;
  services: Service[];
  articles: Article[];
  /** Customer messages since the last booking, oldest first, current message last. */
  openMessages: string[];
  /** The last thing the business said, to understand a bare name as an answer. */
  lastReply: string | null;
  knownName: string | null;
  /** What this customer has already given, for a business that visits. */
  knownAddress: string | null;
  knownPhone: string | null;
  /** The address and number in this message. */
  visit: VisitDetails;
}

/** Questions this agent asks while booking, so "tomorrow" or "1pm" is understood as the answer. */
const BOOKING_QUESTION =
  /(untuk hari apa|layanan apa|mau pilih|hari lain|tanggal lain|atas nama siapa|which day|which service|which one (would|works)|another (day|date)|what name should i put|under the name "|atas nama "|cekkan jadwalnya|check the schedule|check free times)/i;
const YES = /^\s*(ya|iya|boleh|mau|yes|yep|yeah|yup|sure|ok(ay)?|please)\b/i;
const YES_ONLY = /^\s*(ya|iya|yes|yep|yeah|yup|sure|ok(ay)?|no|nope|tidak|please|yes please)\s*[.!]*$/i;
/** "11am please", "I'll take 11am", "jam 10 aja kak": a time and nothing that could be a question or a doubt. */
const PLAIN_PICK =
  /^\s*(?:(?:(?:(?:jam|pukul|pkl|at) ?)?\d{1,2}(?:[:.]\d{2})?(?: ?(?:am|pm|pagi|siang|sore|malam|o'?clock))?|yes|yep|yeah|yup|ok(?:ay)?|sure|great|perfect|i'?ll (?:take|have|do|go (?:with|for))|let'?s (?:do|go with)|can i (?:have|get|do|take)|the|one|slot|on|for|works(?: for me)?|is (?:fine|good|great|better|perfect|ok(?:ay)?)|sounds good|make it|actually|instead|can we do|tomorrow|besok|lusa|(?:mon|tues|wednes|thurs|fri|satur|sun)day|senin|selasa|rabu|kamis|jum'?at|sabtu|minggu|morning|afternoon|arvo|ya|iya|oke|boleh|saya|mau|pilih|ambil|yang|aja|saja|deh|hari|please|pls|thanks|thank you|cheers|ta|mate|kak|makasih|terima ?kasih)(?=[\s,!]|\.(?!\d)|$)[\s,.!]*)+$/i;
/** What may be left of "Please book a leaking tap on Friday at 7am under the name Sam" once the details are taken out. */
const REQUEST_WORDS =
  /\b(?:hi|hello|hey|halo|hai|book(?:ing)?(?: (?:me|us)(?: in)?)?(?: for)?|i(?:'d| would) like(?: to)?|i(?: want|'?d love) to|can (?:i|you|we)|could (?:i|you|we)|a|an|bisa|tolong|untuk|buat|tanggal|tgl)\b/gi;

/**
 * A complete request with nothing else in it, such as the text behind a time button. This is a closed list
 * on purpose: one unknown word and the request is read back first.
 */
function isPlainRequest(text: string, service: Service | null, customer: string | null): boolean {
  if (!service || !INTENT.booking.test(text)) return false;
  const escape = (v: string) => v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // "Sam But Not Sure" or "sam pending approval" is more than a name. Two words count only when written as a name.
  const written = customer ? (text.match(new RegExp(escape(customer), "iu"))?.[0] ?? "") : "";
  if (NOT_A_NAME.test(written)) return false;
  if (written.includes(" ") && !written.split(" ").every((w) => /^\p{Lu}[\p{L}'.-]*$/u.test(w) && (w.length < 2 || w !== w.toUpperCase()))) return false;
  let rest = text.replace(/\?/g, ".");
  if (customer) rest = rest.replace(new RegExp(`(?:\\b(?:atas nama|a\\.n\\.?|an\\.?|nama saya|namaku|namanya|under(?: the name)?(?: of)?|(?:(?:my|the) )?name(?:'s| is))\\s*:?\\s+)${escape(customer)}(?![\\p{L}'-])`, "iu"), " ");
  for (const key of [service.nameEn, service.nameId, ...service.aliases].sort((a, b) => b.length - a.length)) rest = rest.replace(new RegExp(`(?<!\\p{L})${escape(key)}(?!\\p{L})`, "giu"), " ");
  rest = rest
    .replace(/\b\d{4}-\d{2}-\d{2}\b/g, " ")
    .replace(/\b\d{1,2}(?:st|nd|rd|th)?(?: of)? ([a-z]{3,9})\b(?: \d{4}\b)?/gi, (all, month: string) => (MONTHS.some((m) => m.test(month.toLowerCase())) ? " " : all))
    .replace(REQUEST_WORDS, " ");
  return PLAIN_PICK.test(rest.replace(/^[\s,.!]+/, ""));
}

/** A time in digits. Hours without "am" or "jam" need `hourAfter`, which knows what a house number looks like. */
const CLOCK = /\b(?:jam|pukul|pkl)\s*\d{1,2}(?:[.:]\d{2})?(?:\s*(?:pagi|siang|sore|malam|am|pm)\b)?|\b\d{1,2}[.:]\d{2}(?:\s*(?:am|pm)\b)?(?!\d)|\b\d{1,2}\s*(?:am|pm)\b/gi;
const HOUR_IN_LIST = hourAfter("at|about|or|and|to|for|in|do|make|make it|book|the|atau|dan|ke", "gi");
/** Where a new thought starts, so that "I can't make 7am can you book 11" is a no and a request. "7am and 11am" stays together. */
const CLAUSE =
  /[,;!?\n]+|\.(?!\d)|\s+[-–]\s+|(?=\b(?:can (?:you|i|we)|could (?:you|i|we)|please(?=\s+\w)|instead of|rather than|except|other than|apart from|not (?:at |the )?\d{1,2}(?:[:.]\d{2})?(?: ?[ap]m)?|(?:bukan|jangan) (?:jam|pukul)|so|because|cause|cos|since|as (?:i|we|my|the|it|that)|if|and(?<!\d ?(?:am|pm)? and(?= (?:also )?(?:at )?\d))|tapi|selain|kecuali|karena|soalnya|jadi|makanya|kalau)\b)|(?<!\b(?:anything|any ?time|all|everything) )(?=\bbut\b)|(?<!(?:n'?t|cannot|not|never|to|you|i|we|a|the|my|jangan|gak|nggak|tidak|mau|bisa) )(?=\bbook(?:ing)?\b)/i;
const NO =
  /\b(?:(?:ca|wo|do|does|did|is|are|would|could)n'?t|cannot|not|never|no (?:good|way|to)|no(?=[\s.!]*$)|neither|nor|at work|(?:is|are) out|unable|unavailable|impossible|except|(?:anything|any ?time|all|everything) but|instead of|rather than|other than|apart from|skip|avoid|too (?:\w+ )?(?:early|late|soon)|busy|working|clash\w*|conflict\w*|hard|tough|difficult|tricky|bad|worst|awkward|e?ngga?k?|gak?|gk|tidak|bukan|jangan|selain|kecuali|(?:ngg|g)ak?bisa|sibuk|bentrok|susah|terlalu|ke(?:pagi|siang|sore|malam)an)\b/i;
/** "Why not 7am?", "I'm not home before 11am" and "jam 10 bisa gak?" are not a no to that time. */
const NOT_A_NO =
  /\b(?:why not|if not|(?:why )?can'?t (?:you|we)|why can'?t i|don'?t mind|not (?:sure|yet|urgent|bad|an? (?:problem|issue))|(?:n'?t|not)(?: [a-z]+){0,4} (?:before|until|till|after|earlier|later)|(?:bisa|ada|boleh|kosong|available)(?: [a-z\d.]+){0,3} (?:e?ngga?k?|gak?|gk|tidak)(?! (?:bisa|mau|cocok|ada|jadi))|(?:e?ngga?k?|gak?|gk|tidak) (?:masalah|apa))\b|\b(?:e?ngga?k?|gak?|gk|tidak)(?=(?: (?:kak|ya|min|dok|mas|mbak|sih|nih))*\s*$)|n'?t(?: [a-z]+){0,4} (?:before|until|till|after)\b/gi;

/*
 * A no counts against a time or a day only in two forms, built from closed word lists: "7am is too early" and
 * "I can't do 7am". Any other wording with a no in it ("I'm busy until 11am") is unsure, and then every free
 * time is offered. An open list of ways to say no, or to say yes, always misses one.
 */
const HOUR = "(?:(?:jam|pukul|pkl|at) ?)?\\d{1,2}(?:[:.]\\d{2})?(?: ?(?:am|pm))?(?!\\d)";
const HOURS = `${HOUR}(?:\\s*(?:&|-|and|or|nor|to|until|atau|dan|sampai)\\s*(?:also )?${HOUR})*`;
const DAY = "(?:on )?(?:today|tomorrow|(?:mon|tues|wednes|thurs|fri|satur|sun)day|hari ini|besok|lusa|(?:hari )?(?:senin|selasa|rabu|kamis|jum'?at|sabtu|minggu))";
const BEFORE_NO = "(?:(?:sorry|unfortunately|both|no|nope|nah|well|actually|hmm|oh|but|and|so|because|since|cause|cos|as|if|i'm afraid|i think|the|either|maaf|aduh|wah|yah|kak|tapi|karena|soalnya|jadi|kalau|dan)\\b[\\s:]*)*";
const LINK = "(?:'s)?(?:\\s+(?:is|are|would|really|just|unfortunately|sadly|sorry|itu|saya)\\b)*\\s*";
const AFTER_NO = "(?:\\s|(?:do|make|be|have|get|take|manage|want|like|book|come|able|available|think i can|it|me|in|for|on|to|home|there|here|around|free|the|either|both|with|at|jam|mau|bisa|ambil)\\b)*";
const TAIL = "(?:[\\s.!]|(?:on that day|that day|today|tomorrow|at all|either|for me|sorry|unfortunately|sadly|thanks|mate|besok|kak|ya|maaf)\\b)*";
const thenNo = (what: string) => new RegExp(`^\\s*${BEFORE_NO}${what}${LINK}(?=${NO.source})`, "i");
const noThen = (what: string) => new RegExp(`^${AFTER_NO}${what}${TAIL}$`, "i");
const HOUR_THEN_NO = thenNo(HOUR);
const HOURS_THEN_NO = thenNo(HOURS);
const NO_THEN_HOUR = noThen(HOUR);
const NO_THEN_HOURS = noThen(HOURS);
const NEITHER_HOURS = new RegExp(`\\bneither ${HOURS}`, "i");
const DAY_THEN_NO = thenNo(DAY);
/** After "tomorrow doesn't": "work for me", and not "work at 7am" or "suit in the morning". */
const DAY_ENDING = new RegExp(`^(?:\\s|(?:work|suit|good|great|ideal|possible|available|an option|going to|for (?:me|us)|bisa)\\b)*${TAIL}$`, "i");
const NO_THEN_DAY = noThen(DAY);
const STARTS_WITH_TIME = new RegExp(`^\\s*${HOUR}`, "i");
const ONLY_A_TIME = new RegExp(`^\\s*${HOUR}\\s*$`, "i");

interface Clause {
  said: string;
  /** It holds a no, about anything. */
  no: boolean;
  /** The no is about the times in it, for certain. */
  refusesTime: boolean;
  refusesDay: boolean;
}

function clauses(text: string, aboutService: (clause: string) => boolean): Clause[] {
  const parts: Clause[] = [];
  const add = (said: string) => {
    const last = parts.at(-1);
    const readable = said.replace(NOT_A_NO, (m) => " ".repeat(m.length));
    const found = readable.match(NO);
    // "The toilet does not flush, 1pm" is a no about the toilet.
    if (!found || (aboutService(said) && !/\b(?:do|make|not)\b.{0,12}\d/i.test(said))) {
      // "I can't do 7am, or 11am": a time on its own after "and" or "or" follows the clause before it.
      const alone = /\d ?(?:am|pm)?\s*$/i.test(last?.said ?? "") && /^\s*(?:and|or|atau|dan)\b/i.test(said) && said.replace(CLOCK, "").replace(/\b(?:and|or|atau|dan|at|\d{1,2})\b/gi, "").trim() === "";
      parts.push({ said, no: alone && Boolean(last?.no), refusesTime: alone && Boolean(last?.refusesTime), refusesDay: false });
      return;
    }
    const end = found.index! + found[0].length;
    const afterNo = readable.slice(end);
    // "jam 10 gak bisa jam 8" can turn down either time, "jam 8 gak bisa jam 10 aja" only the first.
    if (HOUR_THEN_NO.test(readable) && /\d/.test(afterNo) && !NO_THEN_HOUR.test(afterNo)) {
      parts.push({ said: said.slice(0, end), no: true, refusesTime: true, refusesDay: false });
      add(said.slice(end));
      return;
    }
    // "gak bisa jam 10?" asks. "I can't do anything other than 11am" wants 11am.
    const asks = text.includes(`${said.trim()}?`);
    // "I have work at 7am so I can't 11am" and "jam 8? gak bisa jam 10": the no may be about the time before it.
    const followsTime = Boolean(last && !last.no && /\d/.test(last.said) && (/^\s*(?:so|jadi|makanya)\b/i.test(said) || text.includes(`${last.said.trim()}?`)));
    const only = /^\s*(?:instead of|rather than|except|other than|apart from|selain|kecuali)\b/i.test(said) && Boolean(last?.no) && !/\d/.test(last!.said);
    // In "11am and 7am is too early" the no is about one of them.
    const list = HOURS_THEN_NO.test(readable) && !/\d/.test(afterNo) && (HOUR_THEN_NO.test(readable) || !/(?:'s| is|isn'?t|doesn'?t|does not|clashes)\b/i.test(readable));
    parts.push({
      said,
      no: true,
      refusesTime: !asks && !only && !followsTime && (list || (!/\d/.test(readable.slice(0, found.index)) && NO_THEN_HOURS.test(afterNo)) || NEITHER_HOURS.test(readable)),
      refusesDay: !asks && !only && ((DAY_THEN_NO.test(readable) && DAY_ENDING.test(afterNo)) || NO_THEN_DAY.test(afterNo)),
    });
  };
  // "7am, 11am and 1pm don't work" turns down all three.
  const joined = text.replace(/(\d ?(?:am|pm)?),(?= ?\d{1,2} ?(?:am|pm)?(?:,? (?:and|or) \d{1,2} ?(?:am|pm)?)? (?:don'?t|do not|are|aren'?t|both)\b)/gi, "$1 and");
  joined.split(CLAUSE).forEach(add);
  return parts;
}

/** "I can't do the morning, afternoon is fine" without the morning. */
const withoutNo = (parts: Clause[]) => parts.map((c) => (c.no ? "" : c.said)).join(", ");

/**
 * The times in a message, split into those the customer turns down and the rest. Reading a no is
 * guesswork, so it only decides what is offered next: `mayBook` never relies on it.
 */
function readTimes(parts: Clause[], text: string, answersTime: boolean): { wanted: string[]; refused: string[]; unsure: boolean } {
  const wanted = new Set<string>();
  const refused = new Set<string>();
  let unsure = false;
  const inList = text.search(CLOCK) >= 0 || BARE_HOUR.test(text.toLowerCase());
  for (const [i, { said, no, refusesTime }] of parts.entries()) {
    // "7am, 11am no good" can turn down one time or both.
    const next = parts[i + 1];
    if (!no && next?.no && ONLY_A_TIME.test(said) && STARTS_WITH_TIME.test(next.said)) unsure = true;
    const times = [...(said.match(CLOCK) ?? [])];
    const rest = said.replace(CLOCK, " ");
    // "11 please" and "7 is too early" hold a time only as the answer to a question about the booking.
    if (answersTime && (no || PLAIN_PICK.test(said))) times.push(...[...rest.matchAll(ANY_HOUR)].map((m) => `at ${m[1]}`));
    else for (const m of rest.matchAll(inList || answersTime ? HOUR_IN_LIST : hourAfter("at", "gi"))) times.push(`at ${m[1]}`);
    for (const t of times) {
      const time = parseTime(t);
      if (!time) continue;
      if (no && !refusesTime) unsure = true;
      (refusesTime ? refused : wanted).add(time);
    }
  }
  if (unsure) return { wanted: [...wanted, ...refused], refused: [], unsure };
  return { wanted: [...wanted].filter((t) => !refused.has(t)), refused: [...refused], unsure };
}
const PAST = /\b(had|was|were|did|didn't|showed|fixed on)\b/i;
/** "ok thanks", "sure, I'll think about it": polite, but not a yes to booking. */
const NOT_YET = /^\s*(ok(ay)?|ya|iya)\b.*\b(thanks|thank you|cheers|ta|makasih|terima ?kasih)\b|\b(think about it|not sure|changed my mind|never ?mind|nah|check with|forget (it|about it)|leave it|too (expensive|much)|another time|hold on|(doesn't|don't) matter|^stop|ga usah|lain kali|kemahalan|let you know|get back to you|don't|do not|no need|not (now|yet)|maybe later|kabari|pikir\w*|nanti (dulu|saja|aja)|jangan|nggak|gak|tidak(?! masalah)|belum)\b/i;
/** The last question before a visit is booked. It repeats what was agreed, so the next message can be read against it. */
const ASKED_FOR_VISIT = /the plumber needs (?:a|the) /i;
const ASK_NAME = { id: "atas nama siapa", en: "what name should I put" };

export function handoffReason(need: HandoffNeed, text: string, lang: Lang, business: BusinessId): string {
  const copy = copyFor(business, lang);
  const label = {
    safety: copy.safetyLabel,
    complaint: lang === "id" ? "Komplain pelanggan" : "Customer complaint",
    human_request: copy.humanLabel,
    promised: copy.followUpLabel,
  }[need];
  const quote = text.length > 110 ? `${text.slice(0, 107)}...` : text;
  return `${label}: "${quote}"`;
}

export function handoffReply(need: HandoffNeed, text: string, lang: Lang, business: BusinessId): string {
  const copy = copyFor(business, lang);
  return emergencyReply(text, business, lang) ?? (need === "safety" ? copy.safety : copy.handoff);
}

export async function runRules(input: RulesInput, ctx: ToolContext): Promise<string> {
  const { lang, services, articles, today } = input;
  const id = lang === "id";
  const { business } = ctx;
  const details = input.visit;
  // The open question of a booking. It is repeated after an answer to something else, so the booking is not lost.
  const pending = input.lastReply?.split("\n").find((l) => ASKED_FOR_VISIT.test(l) || CONFIRM_NAME.test(l) || l.toLowerCase().includes(ASK_NAME[lang].toLowerCase())) ?? null;
  const lastReply = pending ?? input.lastReply;
  const askedForVisit = ASKED_FOR_VISIT.test(lastReply ?? "");
  // An address or a number and nothing else is a yes to the booking that was read out with the question.
  const unreadablePhone = askedForVisit && !input.knownPhone && !details.phone && /(?:\d[\s-]?){6,}/.test(details.rest);
  const answersVisit = askedForVisit && (details.address !== null || details.phone !== null || details.streetOnly || unreadablePhone);
  const text = answersVisit && (details.streetOnly || unreadablePhone || onlyFiller(details.rest)) ? "yes" : straightQuotes(details.rest).trim();
  const playbook = PLAYBOOKS[business.id];
  const copy = copyFor(business.id, lang);
  const money = (amount: number) => formatMoney(amount, lang, business.currency);
  const clock = (time: string) => formatTime(time, lang, business.clock);
  const name = (s: Service) => (id ? s.nameId : s.nameEn);
  const articleBody = (articleId: string) => {
    const a = articles.find((x) => x.id === articleId);
    return a ? (id ? a.bodyId : a.bodyEn) : "";
  };
  const serviceIn = (message: string) => {
    const hint = playbook.serviceHints?.find((h) => h.pattern.test(message));
    return services.find((s) => s.id === hint?.serviceId) ?? findService(message, services);
  };
  const answersTime = /(which one|pilih (jam|yang)|what name should i put|atas nama|under the name ")/i.test(lastReply ?? "");
  const aboutService = (clause: string) => serviceIn(clause) !== null;
  const { wanted, refused, unsure } = readTimes(clauses(text, aboutService), text, answersTime);
  const wantedTime = !unsure && wanted.length === 1 ? wanted[0]! : null;
  const namesTime = wanted.length + refused.length > 0;
  const article = (topic: Topic) => articleBody(playbook.articles[topic]);

  const need = handoffNeed(withoutContact(input.text, details, lastReply), business.id) ?? (has(text, INTENT.change) ? "human_request" : null);
  if (need) {
    await executeTool("request_human_handoff", { reason: handoffReason(need, text, lang, business.id).slice(0, 200) }, ctx);
    return has(text, INTENT.change) ? `${article("change")} ${handoffReply(need, text, lang, business.id)}` : handoffReply(need, text, lang, business.id);
  }

  const readBack = lastReply?.match(CONFIRM_NAME)?.[1] ?? null;
  const askedForName = readBack !== null || Boolean(lastReply?.toLowerCase().includes(ASK_NAME[lang].toLowerCase()));
  // A booking committed by a parallel message can push this one out of openMessages.
  const newestFirst = [text, ...input.openMessages.map((m) => readVisitDetails(straightQuotes(m), business).rest).reverse()];
  const pick = <T>(fn: (s: string) => T | null): T | null => {
    for (const m of newestFirst) {
      const v = fn(m);
      if (v !== null) return v;
    }
    return null;
  };

  const priceText = playbook.notPrice ? text.replace(playbook.notPrice, "") : text;
  // "jam berapa" asks for a time, not a price.
  const asksPrice = has(priceText.replace(/\bjam berapa\b/gi, ""), INTENT.price);
  const asksBooking = (m: string) => has(m, INTENT.booking) || Boolean(playbook.extraBooking?.test(m));
  const isQuestion = has(priceText, INTENT.price) || has(text, INTENT.hours) || has(text, INTENT.address) || has(text, INTENT.payment) || playbook.extraQuestions.some((q) => q.pattern.test(text));
  const bookingNow = asksBooking(text) || (!isQuestion && (!PAST.test(text) || /\b(tomorrow|besok|lusa)\b/i.test(text)) && serviceIn(text) !== null && parseDate(text, today) !== null) || (has(text, INTENT.slots) && !asksPrice);
  const bookingOpen = BOOKING_QUESTION.test(lastReply ?? "") || input.openMessages.some((m) => asksBooking(m) || has(m, INTENT.slots));
  const saysYes = YES.test(text) && !NOT_YET.test(text);
  const answersBooking = askedForName || saysYes || namesTime || parseDate(text, today) !== null || serviceIn(text) !== null;

  const answered = askedForName && !parseDate(text, today) ? parseName(text, true, lang) : null;
  const repeatsName = readBack !== null && bareAnswer(text).rest.toLowerCase() === readBack.toLowerCase() && !/^\s*(no|nope|nah|bukan|salah)\b/i.test(text);
  const confirmed = readBack !== null && ((PLAIN_YES.test(text) && !ONLY_THANKS.test(text)) || repeatsName);
  // A name that is also a service ("Hot Water") is never clear.
  const clearName = confirmed ? readBack : answered && isClearlyName(text, answered) && !serviceIn(answered) ? answered : null;
  // Without that question, only a plain choice of a time or a plain request books. Free text can hold a condition, a doubt or
  // a time the customer turned down, in more ways than a word list can cover, so it is read back.
  const mayBook = askedForName ? clearName !== null : PLAIN_PICK.test(text) || isPlainRequest(text, serviceIn(text), parseName(text, false, lang));
  // "no thanks" or "let me think about it" instead of a name: nothing is booked.
  if (askedForName && !clearName && (NOT_YET.test(text) || (!answered && (has(text, INTENT.thanks) || (/^\s*(no|nope)\b/i.test(text) && !namesTime && !/\bnam[ae]/i.test(text))))))
    return id ? "Baik kak, belum ada yang dibooking ya. Kabari saja kalau sudah siap." : "No worries, nothing is booked yet. Just message us when you're ready.";

  if (pending && asksIfBot(text) && !bookingNow && !namesTime) return `${copy.disclosure}\n${pending}`;
  if (bookingNow || (bookingOpen && answersBooking && !isQuestion)) {
    return bookingFlow();
  }

  const parts: string[] = [];
  if (has(text, INTENT.discount)) parts.push(article("discount"));
  if (has(priceText, INTENT.price)) {
    await executeTool("list_services_and_prices", {}, ctx);
    const s = serviceIn(text);
    if (s) {
      parts.push(
        id
          ? `${name(s)} harganya ${money(s.price)}, sekitar ${s.durationMin} menit ya kak. ${s.noteId}`
          : `${name(s)} is ${money(s.price)} and takes about ${s.durationMin} minutes. ${s.noteEn}`,
      );
      await executeTool("update_lead_profile", { service_interest: name(s), urgency: "low", lead_score: 40 }, ctx);
    } else if (!has(text, INTENT.hours) || /\b(harga|layanan|price|service)/i.test(priceText)) {
      parts.push(`${id ? "Ini daftar layanan dan harganya kak:" : "Here are our services and prices:"}\n${services.map((x) => `• ${name(x)}: ${money(x.price)}`).join("\n")}`);
    }
  }
  if (has(text, INTENT.hours)) parts.push(article("hours"));
  if (has(text, INTENT.address)) parts.push(article("address"));
  if (has(text, INTENT.payment)) parts.push(article("payment"));
  for (const q of playbook.extraQuestions) {
    const body = articleBody(q.article);
    if (q.pattern.test(text) && !parts.includes(body)) parts.push(body);
  }
  if (parts.length > 0) {
    const greet = has(text, INTENT.greeting) ? (id ? "Halo kak! " : "Hello! ") : "";
    if (!pending && has(priceText, INTENT.price)) parts.push(copy.offerSchedule);
    return `${greet}${parts.join(parts.some((p) => p.includes("\n")) ? "\n\n" : " ")}${pending ? `\n\n${pending}` : ""}`;
  }

  if (asksIfBot(text)) return copy.disclosure;
  if (has(text, INTENT.thanks) || (YES.test(text) && !saysYes)) return copy.thanks;
  const service = serviceIn(text);
  if (service) {
    await executeTool("list_services_and_prices", {}, ctx);
    return id
      ? `${name(service)} harganya ${money(service.price)} kak. ${service.noteId} Mau booking untuk hari apa?`
      : `${name(service)} is ${money(service.price)}. ${service.noteEn} Which day would you like to book?`;
  }
  return has(text, INTENT.greeting) ? copy.welcome : pending ? `${copy.notUnderstood}\n${pending}` : copy.notUnderstood;

  /** What is still missing before a plumber can be sent, or null. */
  function askForVisit(service: Service, when: string, customer: string): string | null {
    if (!business.visit || (input.knownAddress && input.knownPhone)) return null;
    const needs = [...(input.knownAddress ? [] : ["street address with the suburb"]), ...(input.knownPhone ? [] : ["phone number"])].join(" and a ");
    const outside = details.streetOnly && !input.knownAddress ? `We only book visits in these suburbs: ${business.visit.suburbs.join(", ")}. If yours is not there, say "talk to a person".\n` : "";
    const phone = unreadablePhone ? "I couldn't read that phone number. Please include the area code, such as 02, or send a mobile number.\n" : "";
    return `${outside}${phone}Nearly done: ${name(service)}, ${when}, under the name "${customer}". The plumber needs a ${needs}. Could you send ${needs.includes(" and ") ? "both" : "it"}?`;
  }

  async function bookingFlow(): Promise<string> {
    const service = pick(serviceIn);
    // "I can't make tomorrow, what about Saturday" asks for Saturday.
    // "I can't do tomorrow" on its own asks for another day, whatever was said before it.
    const asked = pick((m) => {
      const parts = clauses(m, aboutService);
      const kept = parseDate(withoutNo(parts), today);
      return kept ?? (parts.some((c) => c.refusesDay) ? "another" : parseDate(m, today));
    });
    const date = asked === "another" ? null : asked;
    // A time or part of the day only counts from the message that also set or followed the date.
    // The question about the name states the time. An older message may hold one the customer has since refused.
    const time = wantedTime ?? (askedForName && !namesTime ? parseTime(lastReply ?? "") : null);
    const period = time || namesTime ? null : pick((m) => parsePeriod(withoutNo(clauses(m, aboutService))));
    const customer = askedForName ? clearName : (pick((m) => parseName(m, false, lang)) ?? input.knownName);

    if (service || customer || date) {
      await executeTool(
        "update_lead_profile",
        {
          name: customer,
          service_interest: service ? name(service) : null,
          urgency: date ? "high" : "medium",
          preferred_time: date ? `${formatDate(date, lang, "short")}${time ? `, ${clock(time)}` : ""}` : null,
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
    const visitQuestion = time && customer && mayBook ? askForVisit(service, `${day} at ${clock(time)}`, customer) : null;
    if (time && customer && mayBook && !visitQuestion) {
      const r = await executeTool("create_booking", { service_id: service.id, date, time, customer_name: customer, ...(business.visit ? { address: input.knownAddress, phone: input.knownPhone } : {}) }, ctx);
      if (r.ok) {
        const code = String(r.booking_code);
        const price = money(Number(r[priceKey(business)]));
        if (r.already_booked) return id ? `Booking itu sudah tercatat kak, kodenya ${code}. Tidak perlu booking ulang ya.` : `That booking is already in our system, code ${code}. No need to book again.`;
        return id
          ? `Booking berhasil ya kak ${customer}!\n${name(service)}, ${day} jam ${clock(time)}\nBiaya ${price}, ${copy.paymentNote}\nKode booking: ${code}\n${copy.arrival}`
          : `You're booked, ${customer}!\n${name(service)}, ${day} at ${clock(time)}\n${business.visit ? `${r.address}, phone ${r.phone}\n` : ""}${price}, ${copy.paymentNote}\nBooking code: ${code}\n${copy.arrival}`;
      }
      const free = Array.isArray(r.available_times) ? (r.available_times as string[]) : [];
      const why = r.error === "slot_taken" ? (id ? `sudah penuh` : `is already full`) : id ? `tidak ada di jadwal` : `is not on the schedule`;
      if (free.length === 0) return id ? `Maaf kak, jadwal ${day} jam ${clock(time)} ${why}. Mau coba hari lain?` : `Sorry, ${clock(time)} on ${day} ${why}. Would another day work?`;
      return id
        ? `Maaf kak, ${day} jam ${clock(time)} ${why}. Yang masih kosong: ${free.map(clock).join(", ")}. Mau pilih yang mana?`
        : `Sorry, ${clock(time)} on ${day} ${why}. Still free: ${free.map(clock).join(", ")}. Which one would you like?`;
    }

    const r = await executeTool("check_available_slots", { service_id: service.id, date, period }, ctx);
    const free = (r.available_times as string[] | undefined) ?? [];
    const others = (r.other_available_times as string[] | undefined) ?? [];
    if (time) {
      if (free.includes(time) && inPeriod(time, period)) {
        ctx.offer = null;
        if (visitQuestion) return visitQuestion;
        const place = input.knownAddress ? `, at ${input.knownAddress}${input.knownPhone ? `, phone ${input.knownPhone}` : ""}` : "";
        const toConfirm = customer ?? answered ?? (wantedTime || askedForVisit || details.address || details.phone ? readBack : null);
        if (toConfirm)
          return id
            ? `Saya cek dulu ya kak: ${name(service)}, ${day} jam ${clock(time)}, atas nama "${toConfirm}"? Balas "ya" untuk booking, atau kirim nama yang benar.`
            : `Just checking: ${name(service)}, ${day} at ${clock(time)}, under the name "${toConfirm}"${place}? Reply yes to book, or send me the right ${place ? "name or address" : "name"}.`;
        return id ? `Jam ${clock(time)} masih kosong kak. Booking-nya ${ASK_NAME.id} ya?` : `${clock(time)} is free. ${ASK_NAME.en.replace(/^w/, "W")} on the booking?`;
      }
      return id
        ? `Maaf kak, jam ${clock(time)} tidak tersedia. Yang masih kosong ${day}: ${free.map(clock).join(", ") || "tidak ada"}. Mau pilih yang mana?`
        : `Sorry, ${clock(time)} is not available. Still free on ${day}: ${free.map(clock).join(", ") || "none"}. Which one would you like?`;
    }
    const listed = free.length ? free : others;
    const kept = listed.filter((t) => !refused.includes(t));
    const times = kept.length ? kept : listed;
    if (refused.length && ctx.offer) ctx.offer.times = times;
    if (times.length === 0) return id ? `Maaf kak, ${day} sudah penuh. Mau coba hari lain?` : `Sorry, ${day} is fully booked. Would another day work?`;
    const hello = customer ? (id ? `Ada kak ${customer}! ` : `Yes, ${customer}! `) : "";
    return id
      ? `${hello}Slot ${name(service)} yang kosong ${day}: jam ${times.map(clock).join(", ")}. Mau pilih jam berapa?`
      : `${hello}Free ${name(service)} times on ${day}: ${times.map(clock).join(", ")}. Which one works for you?`;
  }
}
