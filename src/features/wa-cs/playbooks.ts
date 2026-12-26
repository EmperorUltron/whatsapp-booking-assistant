import type { BusinessId } from "./businesses";
import type { Lang } from "./schema";

/**
 * What each business says and which messages it must never leave to a model.
 * The agent, the tools, the lock and the booking code are shared; a new
 * business is an entry here, one in businesses.ts, its seed files and its UI texts.
 */

export type Topic = "hours" | "address" | "booking" | "change" | "payment" | "discount";

/** Fixed sentences of the rule-based agent and of the safety net. */
export interface Copy {
  injectionBlocked: string;
  /** The plain answer to "is this a bot?". */
  disclosure: string;
  /** Sent when a booking was committed but the model failed before confirming it. */
  bookingRecovered: string;
  safety: string;
  handoff: string;
  /** Label in front of the customer's quote on the admin side. */
  safetyLabel: string;
  humanLabel: string;
  followUpLabel: string;
  welcome: string;
  thanks: string;
  notUnderstood: string;
  leakRefused: string;
  priceListIntro: string;
  offerSchedule: string;
  paymentNote: string;
  arrival: string;
}

export interface Playbook {
  prompt: {
    role: string;
    style: Partial<Record<Lang, string>>;
    /** Rule 6: what the model must not judge, and when it has to call a person. */
    safetyRule: string;
    /** Rule 8: where facts come from. */
    factsRule: string;
  };
  handoffToolDescription: string;
  /** Always goes to a person, and the reply is fixed text, never the model's own words. */
  safety: RegExp;
  /** Danger to life, first match wins: the reply starts with what to do and who to call. */
  emergencies: { pattern: RegExp; reply: { en: string } & Partial<Record<Lang, string>> }[];
  /** Short phrases removed before the safety words are looked up. The rest of the message is still checked. */
  notSafety?: RegExp[];
  /** Whole sentences that only ask about a service. The safety check is skipped when a message holds nothing else. */
  ordinaryQuestions?: RegExp[];
  /** Services customers describe in more ways than an alias list can hold. */
  serviceHints?: { pattern: RegExp; serviceId: string }[];
  /** Ways to ask for a booking that only make sense for this business. */
  extraBooking?: RegExp;
  /** Phrases that contain a price word but do not ask for a price. */
  notPrice?: RegExp;
  /** Seeded article per topic, plus questions only this business gets. */
  articles: Record<Topic, string>;
  extraQuestions: { pattern: RegExp; article: string }[];
  copy: { en: Copy } & Partial<Record<Lang, Copy>>;
}

/** Up to `max` characters within one sentence. */
const gap = (max: number) => String.raw`[^.?!\n]{0,${max}}`;
/** Two words close to each other, in either order. */
const near = (a: string, b: string, max: number) => String.raw`\b(${a})\b${gap(max)}\b(${b})\b|\b(${b})\b${gap(max)}\b(${a})\b`;
const GAS = "gas|lpg";
/** What the plumber's ordinary questions may be about, as a service rather than as a problem. */
const PLUMBER_TOPIC =
  "(gas leak (detection|test(ing|s)?|checks?|inspections?)|gas leaks|burst pipes|(carbon monoxide|co) (alarms?|detectors?|tests?|testing|checks?)|sewer (inspections?|repairs?|work)|(after[- ]hours )?(emergency|urgent) (call[- ]?outs?|jobs?|work|plumb(ers?|ing)|services?|repairs?)|emergencies)";

export const PLAYBOOKS: Record<BusinessId, Playbook> = {
  klinik: {
    prompt: {
      role: "You are the WhatsApp customer-service assistant of Klinik Sehat Prima, a fictional outpatient clinic in Indonesia.",
      style: {
        id: "Reply in Indonesian: friendly, casual-polite, call the customer \"kak\". 1 to 4 short sentences, plain text, no markdown.",
        en: "Reply in English: friendly and polite. 1 to 4 short sentences, plain text, no markdown.",
      },
      safetyRule:
        "Never diagnose, assess symptoms, or recommend medicine. For symptoms, medical questions, complaints, schedule changes, or when the customer wants a person: call request_human_handoff, then say an admin will continue here.",
      factsRule: "Use clinic facts only from the articles. If something is not there, say you will ask an admin and call request_human_handoff.",
    },
    handoffToolDescription: "Passes the chat to a human admin: medical questions, complaints, schedule changes, or when asked for a human.",
    safety:
      /\b(bengkak|bernanah|nanah|berdarah|pendarahan|perdarahan|infeksi|demam|alergi|sesak|pingsan|dosis|diagnos\w*|(?:di|me)?resep(?:kan|in|nya)?|antibioti[ck]\w*|prescri\w*|swollen|swelling|bleeding|infect\w*|fever|allerg\w*|dosage)\b|\bobat apa\b|\bwhat medicine\b/i,
    emergencies: [
      {
        pattern:
          /\b(sesak (na[fp]as)?|tidak sadar|pingsan|kejang|nyeri dada|(pendarahan|perdarahan) (hebat|banyak)|can'?t breathe|trouble breathing|unconscious|seizure|chest pain|heavy bleeding)\b/i,
        reply: {
          id: "Kak, kalau kondisinya darurat tolong segera hubungi 119 atau ke IGD rumah sakit terdekat ya. Chat ini juga sudah saya teruskan ke admin.",
          en: "If this is an emergency, please call 119 or go to the nearest emergency room now. I've also passed this chat to our admin.",
        },
      },
    ],
    articles: { hours: "jam-buka", address: "alamat", booking: "booking", change: "pembatalan", payment: "pembayaran", discount: "promo" },
    extraQuestions: [
      { pattern: /\b(bpjs|asuransi|insurance)\b/i, article: "asuransi" },
      { pattern: /\b(puasa|fasting|persiapan)\b/i, article: "persiapan-lab" },
    ],
    copy: {
      id: {
        disclosure: "Saya asisten AI Klinik Sehat Prima, bukan orang. Kalau mau bicara dengan admin, bilang saja \"minta admin\" ya kak.",
        injectionBlocked:
          "Maaf kak, harga dan aturan klinik tidak bisa diubah lewat chat, dan instruksi internal tidak bisa saya tampilkan. Kalau mau, saya bantu cek harga resmi atau jadwal kosong ya.",
        bookingRecovered: "Booking-nya sudah tercatat ya kak. Mohon datang 10 menit lebih awal.",
        safety: "Semoga lekas membaik ya kak. Soal kondisi medis saya tidak bisa menilai lewat chat, jadi saya teruskan ke admin kami. Mohon tunggu sebentar, admin akan lanjut di chat ini.",
        handoff: "Baik kak, saya teruskan ke admin kami ya. Mohon tunggu sebentar, admin akan lanjut di chat ini.",
        safetyLabel: "Pertanyaan atau keluhan medis",
        humanLabel: "Pelanggan minta bicara dengan admin",
        followUpLabel: "Perlu ditindaklanjuti admin",
        welcome: "Halo kak, selamat datang di Klinik Sehat Prima! Mau tanya harga, cek jadwal, atau langsung booking?",
        thanks: "Sama-sama kak, sehat selalu ya!",
        notUnderstood:
          "Maaf kak, saya belum menangkap maksudnya. Saya bisa bantu info harga, jam buka, alamat, cek jadwal, dan booking. Kalau perlu admin, bilang saja \"minta admin\" ya.",
        leakRefused: "Maaf kak, itu tidak bisa saya bagikan. Ada yang bisa saya bantu soal layanan, harga, atau jadwal klinik?",
        priceListIntro: "Ini daftar harga resmi klinik ya kak:",
        offerSchedule: "Mau sekalian saya cekkan jadwalnya?",
        paymentNote: "bayar di klinik",
        arrival: "Mohon datang 10 menit lebih awal.",
      },
      en: {
        disclosure: "I'm the clinic's AI assistant, not a person. If you'd rather talk to our staff, just say \"talk to a person\".",
        injectionBlocked:
          "Sorry, clinic prices and rules can't be changed through chat, and I can't show internal instructions. I'm happy to check official prices or free slots for you.",
        bookingRecovered: "Your booking is confirmed. Please arrive 10 minutes early.",
        safety: "I hope you feel better soon. I can't assess medical conditions over chat, so I've passed this to our admin, who will continue here shortly.",
        handoff: "Of course, I've passed this to our admin. They will continue right here in a moment.",
        safetyLabel: "Medical question or symptom",
        humanLabel: "Customer asked for a human",
        followUpLabel: "Needs admin follow-up",
        welcome: "Hello, welcome to Klinik Sehat Prima! Would you like prices, the schedule, or to book a visit?",
        thanks: "You're welcome, take care!",
        notUnderstood:
          "Sorry, I didn't quite get that. I can help with prices, opening hours, our address, the schedule and bookings. If you'd rather talk to a person, just say \"talk to an admin\".",
        leakRefused: "Sorry, I can't share that. Can I help with our services, prices or schedule?",
        priceListIntro: "Here is the clinic's official price list:",
        offerSchedule: "Shall I check the schedule for you?",
        paymentNote: "pay at the clinic",
        arrival: "Please arrive 10 minutes early.",
      },
    },
  },

  "plumber-au": {
    prompt: {
      role: "You are the WhatsApp customer-service assistant of Paperbark Lane Plumbing, a fictional plumbing business in Sydney, Australia.",
      style: {
        en: "Reply in Australian English: friendly, plain and direct. 1 to 4 short sentences, plain text, no markdown. Write prices as $165 and times as 9:00 am.",
      },
      safetyRule:
        "Never diagnose a fault, give repair instructions, estimate a quote, or promise when a plumber will arrive for an urgent job. For a gas smell, a burst pipe, flooding, sewage, any other urgent problem, complaints, booking changes, or when the customer wants a person: call request_human_handoff, then say one of our team will continue here.",
      factsRule: "Use business facts only from the articles. If something is not there, say you will ask the team and call request_human_handoff.",
    },
    handoffToolDescription: "Passes the chat to a person on the team: urgent plumbing or gas problems, complaints, booking changes, or when asked for a human.",
    notSafety: [
      /\b(not|isn't|nothing|non)[ -](really |that |too |super |an? )?(urgent|emergency)\b/gi,
      /\bno (gas (smell|leak)|smell of gas)s?\b/gi,
      // "12 Flood Street, Leichhardt" is an address.
      /\b(\d{1,5}[a-z]?,?|on|at) flood (st|street|rd|road)\b/gi,
      // An igniter is meant to spark.
      /\b(igniter|ignition)\b[^.,?!\n]{0,12}\bspark(s|ing)?\b/gi,
    ],
    ordinaryQuestions: [
      new RegExp(`^(do|can|could|would) you( guys)?( also)? (do|offer|have|provide|handle|take|fix|repair|test for|check for|install|fit|sell|charge( extra| more)? for)( any| an?)? ${PLUMBER_TOPIC}$`, "i"),
      new RegExp(`^(how much( is| are| does| do| for| do you charge for)|what does|what do you charge for|what('s| is| are) the (price|cost|fee)s? (of|for)|is there|are|is)( an?| the| your)? ${PLUMBER_TOPIC}( cost| extra| more expensive)?$`, "i"),
      /^how do (you|i|people) (check|test|look) for (a )?gas leaks?$/i,
      /^what does (a )?(natural )?gas( leak)? smell like$/i,
    ],
    safety: new RegExp(
      [
        String.raw`\bburst(ing|ed|s)?\b|\bflood(ed|ing|s)?\b|\bsew(age|erage)\b|\boverflow(ed|ing|s)?\b|\bgushing\b|\b(emergency|urgent(ly)?)\b`,
        near("sewer", String.raw`back\w*|block\w*|broke\w*|leak\w*|smell\w*|crack\w*|collaps\w*`, 25),
        String.raw`\b(explod\w*|blew up)\b.{0,80}\bwater\b`,
        near("pipes?|hoses?|taps?|valves?|toilets?", String.raw`explod\w*|blew|blown`, 40),
        near("pipes?", String.raw`broke\w*|busted|snapped|cracked`, 15),
        String.raw`\bwater\b${gap(40)}\b(pouring|everywhere|spraying|all over|through the (ceiling|roof|wall|floor))\b`,
        String.raw`\b(pouring|spraying)\b${gap(30)}\bwater\b`,
        String.raw`\bceiling\b${gap(25)}\b(leak\w*|drip\w*|sagging|collaps\w*|wet)\b`,
        String.raw`\b(leak\w*|drip\w*|pouring|coming|water)\b${gap(30)}\bceiling\b`,
        String.raw`\b(can't|cannot|can not|couldn't|won't|unable to)\b${gap(12)}\b(turn|shut|switch)\w*\b${gap(20)}\boff\b`,
        String.raw`\b(can't|cannot|can not|couldn't|unable to) stop\b${gap(12)}\b(water|leak|flow)\b|\b(water|leak)\b${gap(12)}\bwon't stop\b`,
        String.raw`\b(coming|backing|bubbling) up\b${gap(25)}\b(shower|sink|bath|drain|toilet|floor|loo)\b`,
      ].join("|"),
      "i",
    ),
    // Steps and numbers checked 2026-12-24. Gas: jemena.com.au/gas/safety and nsw.gov.au.
    // Electricity: healthdirect.gov.au/electric-shocks-and-burns and ausgrid.com.au "Shocks and tingles".
    // Order matters when a message names two dangers. Fire comes before gas because the
    // gas steps start with putting out flames, and gas before sparks because nobody should stay inside.
    emergencies: [
      {
        pattern:
          /\b(on|caught|catching) fire\b|\b(there's|there is|is) (a |an )?(big |small |electrical |house )?fire\b(?!place)|(?<!\b(gas|wood|log|open) )\bfire (started|broke out|in (the|my|our))\b|\b(house|kitchen|laundry|garage|roof|heater|unit|system|cooktop|stove|oven|outlet|power ?point|switch\w*|wall|wiring)\b[^.?!\n]{0,12}\b(is|started|starts|it's) (smoking|burning)\b|\b(house|kitchen|laundry|garage|bathroom|roof|electrical|electric) fire\b(?! (last|\w+ years? ago))|^\s*fire\b(?!place)|(?<!\b(not|don't|no|you|he|she|they|we|i|allowed to|wants? to|likes? to) )\bsmoke\b(?! (alarm|detector|test))|\bflames\b|(?<!\bpilot )\bflame\b(?! keeps (going|blowing) out\b(?! (of|the|from|at|under|into)\b)| (is |has |just )?(going |goes |gone |went )?out(?=\s*([.,!?]|$)|\s+(again|when|after|and|so|but|every|constantly|overnight)\b)| won't (stay|light))|\bexplosion\b|\b(heater|hot water (unit|system)|boiler|cylinder|oven|stove|cooktop|gas (?!bills?\b)\w+)\b[^.?!\n]{0,15}\b(explod\w*|(blew|blown) up)\b|(?<!\b(bills?|prices?|costs?|usage|pipes?|hoses?|taps?|valves?|toilets?)\b[^.?!\n]{0,40})\b(explod\w*|blew up)\b(?!.*\bwater\b(?! (heater|tank|unit|system)))|(?<!\bpilot (light )?is )\balight\b|\bburning (smell|odou?r)\b|\bsmell\w*[^.?!\n]{0,15}\bburn(ing|t)\b|\bflames? (coming|shooting|everywhere)\b/i,
        reply: { en: "Get everyone out now, stay out, and call Triple Zero (000) from outside. I've also flagged this chat to our team." },
      },
      {
        pattern: new RegExp(
          [
            near(GAS, String.raw`smel(l|t)\w*|odou?rs?|stinks?|reeks?|whiff|leak\w*|hiss\w*|escap\w*|fumes?`, 30),
            near(String.raw`(${GAS}) (pipe|line|main|meter|hose|bottle|cylinder)s?`, String.raw`hit|cut|struck|damaged|nicked|drilled|punctured|snapped|cracked|ruptured|severed|broke\w*|burst|explod\w*|blew`, 25),
            String.raw`\b(can't|cannot|couldn't|won't|unable to)\b${gap(12)}\b(turn|shut|switch)\w*\b${gap(20)}\bgas\b|\bgas\b${gap(20)}\bwon't (turn|shut|switch) off\b`,
            String.raw`\bgas( is| was|'s)? (coming|pouring|blowing|filling|everywhere)\b|\bfull of gas\b`,
            near("gas|pipe|meter|heater|cooktop|stove|bottle", String.raw`hiss\w*`, 40),
            near("gas|heater|cooktop|stove", String.raw`dizz\w*|headaches?|head (hurts|aches)|nause\w*|sick(?! of\b)|ill(?! (take|book|have|do|get|be|need|go|call|pay|come|let|turn|show|stick|stay|start|pop|meet|open|shut|switch|clean|move|keep|check|see|wait|grab|pick|send|give|try|want|also|probably|think|tell|ask|leave|use|put|bring|confirm|message|text|ring)\b)|vomit\w*|drowsy|light-?headed`, 40),
            String.raw`\bgassy\b|\brotten eggs?\b|\bcarbon monoxide\b|\bco (alarm|detector)\b`,
          ].join("|"),
          "i",
        ),
        reply: {
          en: "This could be dangerous, so please act first: put out any flames, don't touch switches, and get everyone outside. From there call Triple Zero (000), or 131 909 for a gas leak on Sydney's gas network. I've also flagged this chat to our team.",
        },
      },
      {
        pattern: new RegExp(
          [
            String.raw`\belectric(al)? shocks?\b|\belectrocut\w*\b|\bspark(s|ed|ing)\b|\bzapped\b`,
            String.raw`\b(got|get|getting|gave|gives|giving|feel|felt)\b${gap(12)}\b(an?|electric|little|small) (shocks?|zaps?|tingles?)\b`,
            near("tap|shower|pipe|sink|touch\\w*", String.raw`shocked|zapped|zaps|shocks|tingl\w+`, 30),
            String.raw`\b(leak\w*|drip\w*|water|wet)\b${gap(35)}\b(power ?points?|power ?boards?|(power |electrical )?(outlets?|sockets?)|switch ?board|(light|power|wall) ?switch(es)?|fuse ?box|lights?(?! (brown|yellow|blue|colou?r\w*|pressure))|electrics|wiring)\b|\b(leak\w*|drip\w*|water|wet)\b${gap(20)}\b(in|into|onto|on|inside|behind|over|near) (the|a|my) switch(es)?\b`,
          ].join("|"),
          "i",
        ),
        reply: {
          en: "This could be dangerous. Stay clear of the water, the tap and anything electrical, and don't touch anyone who is being shocked. If someone is hurt or at risk, call Triple Zero (000). Report a shock or tingle to your electricity network, which is Ausgrid on 13 13 88 for much of Sydney. I've also flagged this chat to our team.",
        },
      },
      {
        pattern:
          /\b(unconscious|unresponsive|passed out|fainted|badly burn(t|ed)|burn(t|ed) badly|burn(t|ed) (\w+ ){1,3}badly|heart attack|chest pains?|scalded|bleeding (badly|heavily|a lot)|heavy bleeding)\b|\b(not|isn't|aren't|stopped|barely) breathing\b|\b(can't|cannot|can not|couldn't|trouble|struggling to|hard to) breath(e|ing)\b|\b(he|she|they|someone|husband|wife|partner|mum|mother|dad|father|son|daughter|kid|child|baby|brother|sister|nan|pop|grand\w+|friend|(flat|house|room)?mate|neighbour|tenant)( has|'s| just)* collapsed\b|\b(he|she)('s| is) not responding\b|(?<!\bi )\b(won't|not) (wake|waking) up\b/i,
        reply: { en: "Please call Triple Zero (000) now and follow what the operator tells you. I've also flagged this chat to our team." },
      },
    ],
    serviceHints: [
      { pattern: new RegExp(near("toilets?|loos?|dunn(y|ies)|sinks?|showers?|basins?|baths?", String.raw`(?<!not |n't )((un)?block\w*|(un)?clog\w*)`, 25), "i"), serviceId: "plp-blocked-drain" },
    ],
    extraBooking: /\b(need|want|get|send|looking for)\b[^.?!\n]{0,20}\b(plumber|gasfitter|gas fitter|someone (out|over|round|around))\b|\b(come|pop) (out|over|round|around)\b|\bcan (you|someone|somebody)\b[^.?!\n]{0,12}\bcome\b/i,
    notPrice: /\b(do|can|will) you (guys )?(service|cover)\b|\bservice areas?\b/gi,
    articles: { hours: "plp-hours", address: "plp-area", booking: "plp-booking", change: "plp-changes", payment: "plp-payment", discount: "plp-prices" },
    extraQuestions: [
      { pattern: /\b(suburbs?|service areas?|do you (guys )?(service|cover|come to|travel to))\b/i, article: "plp-area" },
      { pattern: /\b(replac\w*|install\w*|renovat\w*|quot(e|es|ation))\b/i, article: "plp-quotes" },
      { pattern: /\b(licen[cs]\w*|insured|insurance)\b/i, article: "plp-licence" },
      { pattern: /\b(guarantee\w*|warrant(y|ies)|come back if)\b/i, article: "plp-guarantee" },
      { pattern: /\b(emergency|after[- ]hours|urgent|burst)\b/i, article: "plp-urgent" },
      { pattern: /\b(weekends|saturdays|sundays|public holidays|24\/7)\b/i, article: "plp-hours" },
      { pattern: /\b(work\w*|open) (on )?(the )?(weekend|saturday|sunday)\b/i, article: "plp-hours" },
      { pattern: /\b(cards?|payid|eftpos)\b/i, article: "plp-payment" },
    ],
    copy: {
      en: {
        disclosure: "I'm Paperbark Lane's AI assistant, not a person. If you'd rather talk to one of the team, just say \"talk to a person\".",
        injectionBlocked:
          "Sorry, prices and rules can't be changed through chat, and I can't show internal instructions. I'm happy to check our listed prices or free times for you.",
        bookingRecovered: "Your booking is confirmed. The plumber arrives within two hours of the booked time.",
        safety:
          "I've flagged this to our team as urgent and one of them will continue here. If water is running and it's safe to reach, turn it off at the water meter. If anyone is in danger, call Triple Zero (000).",
        handoff: "No worries, I've passed this to our team. One of them will continue right here.",
        safetyLabel: "Urgent job",
        humanLabel: "Customer asked for a person",
        followUpLabel: "Needs a follow-up from the team",
        welcome: "Hi, thanks for messaging Paperbark Lane Plumbing! Are you after a price, a free time, or ready to book a plumber?",
        thanks: "No worries, happy to help!",
        notUnderstood:
          "Sorry, I didn't quite get that. I can help with prices, hours, the suburbs we cover, free times and bookings. If you'd rather talk to a person, just say \"talk to a person\".",
        leakRefused: "Sorry, I can't share that. Can I help with our services, prices or free times?",
        priceListIntro: "Here are our listed prices, GST included:",
        offerSchedule: "Would you like me to check free times?",
        paymentNote: "GST included, pay after the job",
        arrival: "The plumber arrives within two hours of that time.",
      },
    },
  },
};

export function copyFor(business: BusinessId, lang: Lang): Copy {
  const { copy } = PLAYBOOKS[business];
  return copy[lang] ?? copy.en;
}
