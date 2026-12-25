import type { Business } from "./businesses";

/**
 * Where a visiting business has to go and which number it can ring.
 * Read from the customer's own words, so it works the same with and without a model.
 */

const STREET_TYPE = "(?:st|street|rd|road|ave?|avenue|dr|drive|ln|lane|pl|place|cres|crescent|pde|parade|hwy|highway|ct|court|cl|close|tce|terrace|way|esplanade|broadway)";
/** Words that show that a number before them is a time, a date or a count and not a house number. */
const NOT_STREET = "(?:am|pm|at|on|in|to|by|and|or|for|from|my|the|our|is|are|please|under|near|before|after|with|o'?clock|(?:mon|tues|wednes|thurs|fri|satur|sun)day|tomorrow|today|days?|hours?|minutes?|january|february|march|april|may|june|july|august|september|october|november|december)";
const UNIT = String.raw`(?:(?:unit|u|flat|apt|apartment|shop|level|lot|suite|villa)\.?\s*\w{1,4}[\s,/]+)?`;
const HOUSE = String.raw`(?<![\d/:.])\d{1,5}[a-z]?(?:\s?[/-]\s?\d{1,5}[a-z]?)?`;
const STREET = new RegExp(String.raw`\b${UNIT}${HOUSE},?\s+(?:(?:the|(?!${NOT_STREET}\b)[a-z][a-z'’.-]*)\s+){0,3}?(?:(?!${NOT_STREET}\b)[a-z][a-z'’.-]*\s+${STREET_TYPE}|the\s+[a-z]+|broadway)\b\.?`, "i");
const STATE_AND_POSTCODE = String.raw`(?:[\s,]+(?:nsw|new south wales))?(?:[\s,]+2\d{3}\b)?(?:[\s,]+australia)?`;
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

/** The address in a tidy form when it ends in a suburb the business covers, or null. The model cannot talk its way past this. */
export function servedAddress(input: string, suburbs: readonly string[]): string | null {
  const text = input.trim().replace(/\s+/g, " ").replace(/[\s.,]+$/, "");
  const m = text.match(new RegExp(`^(.*\\d.*[a-z]{2}.*?)[\\s,]+(?<!\\b(?:north|south|east|west)[\\s,]+)(${oneOf(suburbs)})${STATE_AND_POSTCODE}$`, "i"));
  if (!m) return null;
  const suburb = suburbs.find((s) => s.toLowerCase() === m[2]!.toLowerCase())!;
  return `${m[1]!.replace(/[\s,.]+$/, "")}, ${suburb}`;
}

export interface VisitDetails {
  address: string | null;
  phone: string | null;
  /** A street was given, but no suburb that the business covers. */
  streetOnly: boolean;
  /** The message without the address and the phone number, so their digits are not read as a time or a date. */
  rest: string;
}

export function readVisitDetails(text: string, business: Business): VisitDetails {
  if (!business.visit) return { address: null, phone: null, streetOnly: false, rest: text };
  const { suburbs } = business.visit;
  let rest = text;
  const phone = normalisePhone(rest.match(PHONE)?.[0] ?? "");
  if (phone) rest = rest.replace(new RegExp(PHONE_LEAD + PHONE.source, "i"), " ");

  // A suburb, and not the start of "Newtown Street" or "Croydon Park".
  const suburb = `(?<!\\b(?:north|south|east|west)\\s+)\\b(${oneOf(suburbs)})\\b(?!\\s+(?:${STREET_TYPE}|park|heights|north|south|east|west)\\b)`;
  const street = rest.match(STREET)?.[0];
  if (!street) return { address: null, phone, streetOnly: false, rest };
  const after = rest.slice(rest.indexOf(street) + street.length);
  // "12 High St, Penrith" names its own suburb; "I'm in Newtown, 12 High St" named it before.
  const near = after.match(new RegExp(`^[\\s,]*(?:in\\s+)?${suburb}`, "i"));
  const elsewhere = /^\s*(?:$|[.,!?;\n]\s*(?:$|and\b|my\b|please\b|thanks\b|ph))/i.test(after) ? rest.match(new RegExp(suburb, "i")) : null;
  const found = (near ?? elsewhere)?.[1];
  const address = found ? servedAddress(`${street}, ${found}`, suburbs) : null;
  if (address) rest = rest.replace(new RegExp(`${ADDRESS_LEAD}${escape(street)}${near ? `[\\s,]*(?:in\\s+)?${escape(near[1]!)}${STATE_AND_POSTCODE}` : ""}`, "i"), " ");
  return { address, phone, streetOnly: !address, rest };
}

const FILLER = /^(?:[\s,.!:;&-]|(?:yes|yep|yeah|sure|ok(?:ay)?|no worries|sorry|oops|hi|hey|here you go|it'?s|it is|i'?m|we'?re|my|the|is|and|at|on|in|address|phone|mobile|number|name|please|thanks|thank you|cheers|mate)\b)*$/i;
/** True when nothing is left that could be a question, a doubt or a condition. */
export const onlyFiller = (rest: string) => FILLER.test(rest.replace(/\u2019/g, "'"));
