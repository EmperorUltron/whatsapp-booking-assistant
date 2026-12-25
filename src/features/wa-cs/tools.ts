import { tool, type ToolSet } from "ai";
import type { z } from "zod";
import type { Business } from "./businesses";
import { addDays, formatDate, formatTime, inPeriod, localToday } from "./dates";
import * as db from "./db-queries";
import { PLAYBOOKS } from "./playbooks";
import {
  BOOKING_DAYS,
  MAX_TOOL_CALLS_PER_TURN,
  toolInputs,
  type Lang,
  type QuickReply,
  type Service,
  type ToolEventView,
  type ToolInput,
  type ToolName,
} from "./schema";

/**
 * The agent's complete list of powers. There is deliberately no tool to
 * delete, refund, discount, change a price or contact anyone outside the demo.
 * The session id is bound here by the server; the model never sees or sets it.
 */
export interface ToolContext {
  guestSessionId: string;
  business: Business;
  lang: Lang;
  services: Service[];
  events: ToolEventView[];
  calls: number;
  /** Free times from the latest slot check, offered to the customer as tap-to-reply buttons. */
  offer: { service: Service; date: string; times: string[] } | null;
  booked: boolean;
}

export function createToolContext(guestSessionId: string, business: Business, lang: Lang, services: Service[]): ToolContext {
  return { guestSessionId, business, lang, services, events: [], calls: 0, offer: null, booked: false };
}

type Result = { ok: boolean } & Record<string, unknown>;
type Handlers = { [N in ToolName]: (input: ToolInput<N>, ctx: ToolContext) => Promise<Result> };

const serviceName = (s: Service, lang: Lang) => (lang === "id" ? s.nameId : s.nameEn);

/** The currency is part of the field name, so a model cannot mistake dollars for rupiah. */
export const priceKey = (b: Business) => `price_${b.currency.toLowerCase()}`;

function bookableDate(date: string, b: Business): boolean {
  const today = localToday(b.timeZone);
  return date > today && date <= addDays(today, BOOKING_DAYS);
}

const dateRangeError = (b: Business): Result => ({
  ok: false,
  error: "date_not_bookable",
  bookable_from: addDays(localToday(b.timeZone), 1),
  bookable_until: addDays(localToday(b.timeZone), BOOKING_DAYS),
});

async function freeTimes(ctx: ToolContext, service: Service, date: string): Promise<string[]> {
  const slots = await db.slotsFor(ctx.guestSessionId, service.resource, date);
  return slots.filter((s) => s.available).map((s) => s.time);
}

const handlers: Handlers = {
  async list_services_and_prices(_input, ctx) {
    return {
      ok: true,
      services: ctx.services.map((s) => ({
        service_id: s.id,
        name: serviceName(s, ctx.lang),
        [priceKey(ctx.business)]: s.price,
        duration_min: s.durationMin,
        note: ctx.lang === "id" ? s.noteId : s.noteEn,
      })),
    };
  },

  async check_available_slots(input, ctx) {
    const service = ctx.services.find((s) => s.id === input.service_id);
    if (!service) return { ok: false, error: "unknown_service", valid_ids: ctx.services.map((s) => s.id) };
    if (!bookableDate(input.date, ctx.business)) return dateRangeError(ctx.business);
    const slots = await db.slotsFor(ctx.guestSessionId, service.resource, input.date);
    const available = slots.filter((s) => s.available).map((s) => s.time);
    const matching = available.filter((t) => inPeriod(t, input.period));
    ctx.offer = { service, date: input.date, times: matching.length ? matching : available };
    return {
      ok: true,
      service_id: service.id,
      date: input.date,
      available_times: matching,
      ...(input.period && matching.length === 0 ? { other_available_times: available } : {}),
      full_times: slots.filter((s) => !s.available).map((s) => s.time),
    };
  },

  async create_booking(input, ctx) {
    if (!bookableDate(input.date, ctx.business)) return dateRangeError(ctx.business);
    const r = await db.createBooking(ctx.guestSessionId, {
      serviceId: input.service_id,
      date: input.date,
      time: input.time,
      customerName: input.customer_name,
    });
    if (!r.ok) {
      const service = ctx.services.find((s) => s.id === input.service_id);
      if (!service || r.reason === "human_takeover") return { ok: false, error: r.reason };
      const times = await freeTimes(ctx, service, input.date);
      ctx.offer = { service, date: input.date, times };
      return { ok: false, error: r.reason, available_times: times };
    }
    ctx.booked = true;
    ctx.offer = null;
    await db.updateLead(ctx.guestSessionId, {
      name: r.customerName,
      interest: serviceName(r.service, ctx.lang),
      urgency: "high",
      preferredTime: `${formatDate(r.date, ctx.lang, "short")}, ${formatTime(r.time, ctx.lang, ctx.business.clock)}`,
      score: 100,
    });
    return {
      ok: true,
      booking_code: r.bookingCode,
      service: serviceName(r.service, ctx.lang),
      [priceKey(ctx.business)]: r.service.price,
      date: r.date,
      time: r.time,
      customer_name: r.customerName,
      ...(r.repeated ? { already_booked: true } : {}),
    };
  },

  async update_lead_profile(input, ctx) {
    // Models sometimes pass the service id; the admin should see its name.
    const service = ctx.services.find((s) => s.id === input.service_interest?.toLowerCase());
    const lead = await db.updateLead(ctx.guestSessionId, {
      name: input.name,
      interest: service ? (ctx.lang === "id" ? service.nameId : service.nameEn) : input.service_interest,
      urgency: input.urgency,
      preferredTime: input.preferred_time,
      // A confirmed booking already set the score; a later guess must not lower it.
      score: ctx.booked ? 100 : input.lead_score,
    });
    return lead ? { ok: true, lead } : { ok: false, error: "human_takeover" };
  },

  async request_human_handoff(input, ctx) {
    const status = await db.transitionConversation(ctx.guestSessionId, "request_handoff", input.reason);
    return { ok: true, status: status ?? "already_with_admin" };
  },
};

const descriptions = (b: Business): Record<ToolName, string> => ({
  list_services_and_prices: `Official services with price in ${b.currency} and duration. The only valid source of prices.`,
  check_available_slots: "Free and full times for one service on one date. Call it before offering or confirming any time.",
  create_booking: "Books one slot. Needs service, date, exact time and the customer's name, all given by the customer.",
  update_lead_profile: "Saves what is known about the customer for the admin team.",
  request_human_handoff: PLAYBOOKS[b.id].handoffToolDescription,
});

/** Single entry point for the LLM loop and the rule-based agent: validate, run, time, log. */
export async function executeTool<N extends ToolName>(name: N, rawInput: unknown, ctx: ToolContext): Promise<Result> {
  const started = Date.now();
  let args: unknown = rawInput;
  let result: Result;
  // Counted before running, so parallel calls cannot overshoot the budget.
  if (++ctx.calls > MAX_TOOL_CALLS_PER_TURN) return { ok: false, error: "tool_budget_exhausted" };
  const parsed = (toolInputs[name] as unknown as z.ZodType<ToolInput<N>>).safeParse(rawInput);
  if (!parsed.success) {
    result = { ok: false, error: "invalid_arguments", fields: [...new Set(parsed.error.issues.map((i) => i.path.join(".") || "input"))] };
  } else {
    args = parsed.data;
    try {
      result = await handlers[name](parsed.data, ctx);
    } catch (err) {
      console.error(`[wa-tool] ${name} failed:`, err instanceof Error ? err.message : err);
      result = { ok: false, error: "internal" };
    }
  }
  ctx.events.push({ tool: name, args, result, ok: result.ok, durationMs: Date.now() - started });
  return result;
}

export function buildToolSet(ctx: ToolContext): ToolSet {
  const description = descriptions(ctx.business);
  return Object.fromEntries(
    (Object.keys(toolInputs) as ToolName[]).map((name) => [
      name,
      tool({
        description: description[name],
        inputSchema: toolInputs[name] as z.ZodType<unknown>,
        execute: (input: unknown) => executeTool(name, input, ctx),
      }),
    ]),
  );
}

/** Like WhatsApp's reply buttons: at most three, each a complete message the customer could have typed. */
export function slotButtons(ctx: ToolContext, customerName: string | null): QuickReply[] {
  if (!ctx.offer || ctx.booked) return [];
  const { service, date, times } = ctx.offer;
  return times.slice(0, 3).map((time) => {
    const t = formatTime(time, ctx.lang, ctx.business.clock);
    const d = formatDate(date, ctx.lang);
    const text =
      ctx.lang === "id"
        ? `Booking ${service.nameId} ${d} jam ${t}${customerName ? ` atas nama ${customerName}` : ""} ya kak`
        : `Please book ${service.nameEn} on ${d} at ${t}${customerName ? ` under the name ${customerName}` : ""}`;
    return { label: ctx.lang === "id" ? `Jam ${t}` : t, text };
  });
}
