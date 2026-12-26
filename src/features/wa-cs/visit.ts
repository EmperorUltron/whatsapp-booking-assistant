import type { Business } from "./businesses";

/**
 * Where a visiting business has to go and which number it can ring.
 * Read from the customer's own words, so it works the same with and without a model.
 */

const STREET_TYPE = "(?:st|street|rd|road|ave?|avenue|dr|drive|ln|lane|pl|place|cres|crescent|pde|parade|hwy|highway|ct|court|cl|close|tce|terrace|way|esplanade|broadway|grove|gr|circuit|cct|boulevarde?|blvd|walk|mews|square|sq|gardens|quay|row)";
/** Words that show that a number before them is a time, a date or a count and not a house number. */
const NOT_STREET = "(?:am|pm|at|on|in|to|by|and|or|for|from|my|the|our|is|are|please|under|near|before|after|with|o'?clock|(?:mon|tues|wednes|thurs|fri|satur|sun)day|tomorrow|today|days?|hours?|minutes?|not|no|(?:january|february|march|april|may|june|july|august|september|october|november|december)(?!\\s+(?:st|street|rd|road|ave|avenue|lane)\\b))";
const UNIT = String.raw`(?:(?:unit|u|flat|apt|apartment|shop|level|lot|suite|villa)\.?\s*\w{1,4}[\s,/]+|[a-z]\d{1,3}\s?/\s?)?`;
/** "2 storey terrace", "2 min walk", "2 taps close together": a count, not a house number. */
const COUNTED = "(?:store?ys?|stories|double|single|years?|yrs?|persons?|bed(?:s|ders?|rooms?)?|bdrms?|br|bath(?:s|rooms?)?(?!\\s+(?:st|street|rd|road)\\b)|min(?:s|utes?)?|h(?:ou)?rs?|k?ms?|met(?:re|er)s?|cars?|people|levels?|rooms?|times?|kids|dogs|leaking|leaky|dripping|blocked|clogged|burst|broken|separate|other|more|taps?|toilets?|drains?|sinks?|showers?|pipes?|basins?)";
const HOUSE = String.raw`(?:(?<![\d/:.$])|(?<=\b[a-z]\d{1,3}\s?/\s?))(?!\d+s\b)(?:\d{1,4}[a-z]?\s?/\s?\d{1,5}[a-z]?-\d{1,5}[a-z]?|\d{1,5}[a-z]?(?:\s?[/-]\s?\d{1,5}[a-z]?)?)(?!,?\s+${COUNTED}\b)`;
const STREET = new RegExp(String.raw`\b${UNIT}${HOUSE},?\s+(?:(?:the|(?!${NOT_STREET}\b)[a-z][a-z'’.-]*)\s+){0,3}?(?:(?!${NOT_STREET}\b)[a-z][a-z'’.-]*\s+${STREET_TYPE}|the\s+(?:${STREET_TYPE}|strand|corso|promenade)|broadway)\b\.?`, "i");
const STATE_AND_POSTCODE = String.raw`(?:[\s,]+sydney)?(?:[\s,]+(?:nsw|new south wales))?(?:[\s,]+2\d{3}\b)?(?:[\s,]+australia)?`;
const ADDRESS_LEAD = String.raw`(?:\band\s+)?(?:(?:(?:my|the|our)\s+)?address(?:\s+is|'s)?\s*:?\s*|(?:it'?s|it is|i'?m|i am|we'?re|we are|come to|live)\s+(?:at\s+)?|\bat\s+)?`;

const PHONE = /(?<![\d$])(?:\+?61[\s-]?(?:\(0\)[\s-]?)?|\(?0)[2-478]\)?(?:[\s-]?\d){8}(?!\d)/;
const PHONE_LEAD = String.raw`(?:\band\s+)?(?:(?:(?:my|the|our)\s+)?(?:(?:best|contact|phone|mobile)\s+)*(?:number|phone|mobile|mob|ph)(?:\s+is|'s)?\s*:?\s*|(?:(?:you can|please|just)\s+)?(?:call|ring|text|reach)\s+(?:me\s+)?(?:on|at)\s+|\bon\s+)?`;

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const oneOf = (names: readonly string[]) => [...names].sort((a, b) => b.length - a.length).map(escape).join("|");

/** An Australian mobile or landline number in its usual spacing, or null. */
export function normalisePhone(input: string): string | null {
  const digits = input.replace(/[^\d+]/g, "").replace(/^\+?61(?=0?[2-478]\d{8}$)0?/, "0");
  if (!/^0[2-478]\d{8}$/.test(digits)) return null;
  return digits.startsWith("04") ? digits.replace(/^(\d{4})(\d{3})(\d{3})$/, "$1 $2 $3") : digits.replace(/^(\d{2})(\d{4})(\d{4})$/, "($1) $2 $3");
}

const servedSuburb = (suburbs: readonly string[]) => `(${oneOf(suburbs)})${STATE_AND_POSTCODE}`;
/** "Saint Peters" as in the list, and "3/12 - 14 King St" without the spaces, so it is not read as the date 3/12. "28/12 - 5 King St" is a date. */
const tidy = (text: string) =>
  text
    .replace(/\b(?:saint|st\.)\s+(?=peters\b)/gi, "St ")
    .replace(/(?<!\bon\s)\b(\d{1,4}[a-z]?\s?\/\s?(\d{1,5})[a-z]?)\s*[-\u2013\u2014]\s*(\d{1,5})(?=[a-z]?,?\s+[a-z])/gi, (all, unit: string, from: string, to: string) => (Number(to) > Number(from) && Number(to) - Number(from) <= 40 ? `${unit}-${to}` : all));
/** House number and street with nothing after the street: in "12 High St, Penrith, Newtown" the job is in Penrith. */
const STREET_LINE = new RegExp(String.raw`^(?:.*[\s,/])?${HOUSE},?\s+(?:the\s+)?(?:(?!${NOT_STREET}\b)[a-z][a-z'’.-]*(?:\s+|$)){1,5}$`, "i");
const PAST_THE_STREET = new RegExp(String.raw`\d[a-z]?,?\s+[a-z'’-]+\s+(?:[a-z'’-]+\s+)*?${STREET_TYPE}\.?\s+(?!(?:north|south|east|west)$)[a-z]`, "i");

/** The address in a tidy form when it is a numbered street in a suburb the business covers, or null. */
export function servedAddress(input: string, suburbs: readonly string[]): string | null {
  const text = tidy(input).trim().replace(/\s+/g, " ").replace(/[\s.,]+$/, "");
  const m = text.match(new RegExp(`^(.+?)[\\s,]+(?<!\\b(?:north|south|east|west)\\s+)${servedSuburb(suburbs)}$`, "i"));
  const street = m?.[1]!.replace(/[\s,.]+$/, "");
  if (!m || !street || !STREET_LINE.test(street) || PAST_THE_STREET.test(street)) return null;
  return `${street}, ${suburbs.find((s) => s.toLowerCase() === m[2]!.toLowerCase())}`;
}

const SHORT: Record<string, string> = { street: "st", road: "rd", avenue: "ave", av: "ave", lane: "ln", drive: "dr", place: "pl", crescent: "cres", parade: "pde", highway: "hwy", court: "ct", close: "cl", terrace: "tce", grove: "gr", circuit: "cct", boulevard: "blvd", boulevarde: "blvd", square: "sq", unit: "u", flat: "u", apartment: "u", apt: "u" };
const spelled = (address: string) => address.toLowerCase().replace(/[^a-z\d/]+/g, " ").replace(/[a-z]+/g, (w) => SHORT[w] ?? w).replace(/\bu ?(\w+)[ /]+(?=\d)/, "$1/").trim();
/** "12 High Street" and "12 High St" are the same place. */
export const sameAddress = (a: string, b: string) => spelled(a) === spelled(b);
/** False when a message names another address than this one, or a street that is not this one. */
export const staysAt = (address: string, visit: Pick<VisitDetails, "address" | "street" | "streetOnly">) =>
  visit.address ? sameAddress(address, visit.address) : !visit.streetOnly || (visit.street !== null && spelled(address).startsWith(`${spelled(visit.street)} `));

export interface VisitDetails {
  address: string | null;
  phone: string | null;
  /** A street was given, but no suburb that the business covers. */
  streetOnly: boolean;
  /** That street, when no place at all was named with it, so a suburb sent later belongs to it. */
  street: string | null;
  /** The message without the address and the phone number, so their digits are not read as a time or a date. */
  rest: string;
  /** The same, but never emptied: a wish to talk to a person can stand next to an address. */
  request: string;
}

/** "My 80 year old mum's place in Newtown" is a home. As an answer to "what is the address?", "5 smith place in newtown" is a street. */
const HOME = /\b(?:place|terrace|court|square|row|gardens|way|close)$/;
const ONE_NAME = /\d[a-z]?,?\s+(?!(?:big|small|tiny|little|lovely|nice|old|new|brick|corner|whole|full|modern|narrow)\b)[a-z-]+\s+[a-z]+$/i;

/** Nothing but the end of the thought after a street. */
const STREET_ENDS = /^\s*(?:$|[.,!?;\n]\s*(?:$|and\b|my\b|please\b|thanks\b|ph))/i;

export function readVisitDetails(message: string, business: Business, answersAddress = false): VisitDetails {
  if (!business.visit) return { address: null, phone: null, streetOnly: false, street: null, rest: message, request: message };
  const { suburbs } = business.visit;
  let rest = tidy(message);
  // The last number and the last address win: "not 12 Smith St, it's 14 Smith St".
  const phone = normalisePhone([...rest.matchAll(new RegExp(PHONE, "g"))].at(-1)?.[0] ?? "");
  if (phone) rest = rest.replace(new RegExp(PHONE_LEAD + PHONE.source, "gi"), " ");

  // A suburb, and not the start of "Newtown Street" or "Croydon Park".
  const suburb = `(?<!\\b(?:north|south|east|west)\\s+)\\b(${oneOf(suburbs)})\\b(?!\\s+(?:${STREET_TYPE}|park|heights|north|south|east|west)\\b)`;
  const places = [...rest.matchAll(new RegExp(STREET, "gi"))].map((m) => {
    const before = rest.slice(0, m.index);
    const after = rest.slice(m.index + m[0].length);
    const ends = STREET_ENDS.test(after);
    // "12 High St, Penrith" names its own suburb; "I'm in Newtown, 12 High St" names it just before the street.
    const home = HOME.test(m[0]) && /^\s+in\b/i.test(after) && !(answersAddress && ONE_NAME.test(m[0]));
    const near = after.match(new RegExp(`^[\\s,]*(?:in\\s+)?${suburb}`, "i"))?.[1];
    const lead = ends && !/\bnot\b|n't\b|\bonly\b/i.test(before) ? before.match(new RegExp(`(?:^|\\bin\\s+)${suburb}[\\s,.:]*$`, "i"))?.[1] : undefined;
    const found = near ?? lead;
    return { street: m[0], near, bare: ends && !found, home, turnedDown: /\bnot\s+(?:at\s+)?$/i.test(before), address: found ? servedAddress(`${m[0]}, ${found}`, suburbs) : null };
  });
  // A later street without a place ("it's near 5 Smith St") does not replace a full address.
  const wanted = places.filter((p) => !p.turnedDown && !p.home);
  const place = wanted.findLast((p) => p.address || !p.bare) ?? wanted.at(-1);
  if (!place) return { address: null, phone, streetOnly: false, street: null, rest, request: rest };
  if (!place.address) return { address: null, phone, streetOnly: true, street: place.bare ? place.street : null, rest, request: rest };
  for (const p of places.filter((p) => p !== place)) rest = rest.replace(p.street, " another place ");
  rest = rest.replace(new RegExp(`${ADDRESS_LEAD}${escape(place.street)}${place.near ? `[\\s,]*(?:in\\s+)?${escape(place.near)}${STATE_AND_POSTCODE}` : ""}`, "i"), " ");
  return { address: place.address, phone, streetOnly: false, street: null, rest, request: rest };
}

const ANSWER_LEAD = /^(?:[\s,.!:]|(?:yes|yep|sure|ok(?:ay)?|sorry|it'?s|it is|i'?m|we'?re|i live|my|the|our|street|address|suburb|is|at|in)\b)*/i;
const ANSWER_END = /(?:[\s,.!]|\b(?:and|please|thanks|thank you|cheers|mate)\b)*$/i;

/**
 * The same, for a message that answers the question about the address or the number. Then a bare "Newtown"
 * completes the street sent before it, and a street of any type counts.
 */
export function readVisitAnswer(text: string, lastReply: string | null, earlier: string[], business: Business): VisitDetails {
  const askedForAddress = /\b(?:address|suburb)\b/i.test(lastReply ?? "");
  const d = readVisitDetails(text, business, askedForAddress);
  if (!business.visit || !lastReply) return d;
  const { suburbs } = business.visit;
  const bareSuburb = (t: string) => t.replace(ANSWER_END, "").replace(ANSWER_LEAD, "").match(new RegExp(`^${servedSuburb(suburbs)}$`, "i"))?.[1];
  if (!d.phone && /\b(?:phone|number)\b/i.test(lastReply)) {
    // How people in Sydney write a landline. The confirmation repeats it with the area code.
    const local = d.rest.match(/(?<!\d\)?[\s-]?|[$/+]|\b(?:sg|singapore|nz|hk)\s?)[2-9]\d{3}[\s-]?\d{4}(?![\s-]?\d|\/)/i)?.[0];
    if (local) {
      d.phone = normalisePhone(`02${local}`);
      d.rest = d.rest.replace(local, " ");
    }
  }
  if (d.address || !askedForAddress) return d;
  const said = tidy(d.rest).replace(ANSWER_END, "").replace(ANSWER_LEAD, "");
  const suburb = bareSuburb(d.rest);
  const previous = earlier.at(-1) ?? "";
  const street = suburb ? readVisitDetails(previous, business).street : d.street;
  const place = suburb ?? (d.street ? bareSuburb(readVisitDetails(previous, business).rest) : undefined);
  const address = servedAddress(said, suburbs) ?? (street && place ? servedAddress(`${street}, ${place}`, suburbs) : null);
  if (address) return { ...d, address, streetOnly: false, street: null, rest: "" };
  // A street without a number, a suburb alone, or something that starts like an address: an answer, but not one to send a plumber to.
  return suburb || looksLikeStreet(said) || STREET_NAME.test(said) || new RegExp(`^[^?]{0,50}\\b${servedSuburb(suburbs)}$`, "i").test(said) ? { ...d, streetOnly: true, rest: "" } : d;
}

const STREET_NAME = /^(?:[a-z'’.-]+\s+){1,3}(?:street|st|road|rd|avenue|ave|lane|ln|parade|pde|crescent|cres|terrace|tce|grove)\b(?!\s+(?:parking|address|number|name|access|lights?|level)\b)/i;
const looksLikeStreet = (said: string) => new RegExp(String.raw`^${UNIT}${HOUSE},?\s+(?!${NOT_STREET}\b)[a-z'’.-]+\s*(?:,|\s[a-z'’.-]+,)`, "i").test(said);

const FILLER = /^(?:[\s,.!:;&-]|(?:yes|yep|yeah|sure|ok(?:ay)?|no worries|sorry|oops|hi|hey|here you go|it'?s|it is|i'?m|we'?re|my|the|is|and|at|on|in|address|phone|mobile|number|name|please|thanks|thank you|cheers|mate)\b)*$/i;
/** True when nothing is left that could be a question, a doubt or a condition. */
export const onlyFiller = (rest: string) => FILLER.test(rest.replace(/\u2019/g, "'"));
