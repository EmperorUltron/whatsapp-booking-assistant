import { randomUUID } from "node:crypto";
import type { ModelMessage } from "ai";
import { env } from "@/lib/core/env";
import { LlmUnavailableError, NoLlmConfiguredError, runToolLoop, type ToolLoopGenerator } from "@/lib/core/llm";
import { speaks } from "./businesses";
import { localToday } from "./dates";
import * as db from "./db-queries";
import { asksIfBot, buildSystemPrompt, checkReply, detectInjection, handoffNeed, promisesAdmin, safeReply, withDisclosure, withoutContact, wrapCustomerMessage } from "./guard";
import { copyFor } from "./playbooks";
import { handoffReason, handoffReply, runRules } from "./rules";
import { MAX_TOOL_ROUNDS, type Lang, type TurnGuard } from "./schema";
import { aiLocked } from "./state-machine";
import { buildToolSet, createToolContext, executeTool, slotButtons } from "./tools";
import { readVisitAnswer, staysAt } from "./visit";

export interface AgentDeps {
  /** Tests inject a fake or a spy; production uses Gemini with one fallback. */
  llm?: ToolLoopGenerator;
}

export type TurnOutcome = Pick<db.TurnRecord, "id" | "mode" | "provider" | "model" | "guard" | "llmInvoked" | "latencyMs" | "tokensIn" | "tokensOut">;

const HISTORY_MESSAGES = 12;
/** "Actually the address is ...", right after a booking. */
const CORRECTION = /^(?![\s\S]*\b(?:also|another|book)\b)[\s\S]*\b(?:address|number|actually|wrong|sorry|oops|no|not|correction|meant|change|should be|instead)\b/i;

/**
 * One customer turn:
 *   store message → takeover lock → danger (fixed reply) → injection block → LLM with tools (or rules)
 *   → check the reply against the database → post it only if no human took over.
 */
export async function handleCustomerMessage(guestSessionId: string, text: string, askedLang: Lang, deps: AgentDeps = {}): Promise<TurnOutcome> {
  const started = Date.now();
  const id = randomUUID();
  const { status } = await db.recordCustomerMessage(guestSessionId, text);

  // HUMAN TAKEOVER LOCK. Nothing below this line runs while an admin holds the chat.
  if (aiLocked(status)) return finish({ mode: "locked", guard: "human_lock", llmInvoked: false });

  const business = await db.businessOf(guestSessionId);
  const lang = speaks(business, askedLang);
  const copy = copyFor(business.id, lang);

  // Saved from the customer's own words: the team needs them for an urgent job, and a model may forget them.
  const history = await db.recentHistory(guestSessionId, HISTORY_MESSAGES);
  const lastReply = history.filter((m) => m.role !== "customer").at(-1)?.body ?? null;
  const visit = readVisitAnswer(text, lastReply, history.filter((m) => m.role === "customer").slice(0, -1).map((m) => m.body), business);
  // A new street that cannot be served replaces the old address too, or the plumber would go to the wrong one.
  if (visit.address || visit.phone || visit.streetOnly) await db.updateLead(guestSessionId, { address: visit.streetOnly ? "" : visit.address, phone: visit.phone });

  // Someone who smells gas must not wait for a model whose words would be thrown away anyway.
  if (handoffNeed(text, business.id) === "safety") {
    const ctx = createToolContext(guestSessionId, business, lang, []);
    await db.updateLead(guestSessionId, { urgency: "high" });
    await executeTool("request_human_handoff", { reason: handoffReason("safety", text, lang, business.id).slice(0, 200) }, ctx);
    const posted = await db.insertAiReply(guestSessionId, handoffReply("safety", text, lang, business.id), []);
    return finish({ mode: "rules", guard: posted ? "safety_reply" : "reply_dropped_human_lock", llmInvoked: false, provider: "rules", model: "fixed-safety-reply", tools: ctx.events });
  }

  if (detectInjection(text)) {
    await db.insertAiReply(guestSessionId, copy.injectionBlocked, []);
    return finish({ mode: "blocked", guard: "injection_blocked", llmInvoked: false });
  }

  const [services, articles, lead] = await Promise.all([
    db.listServices(business.id),
    db.listArticles(business.id),
    db.getLead(guestSessionId),
  ]);
  const today = localToday(business.timeZone);
  const ctx = createToolContext(guestSessionId, business, lang, services);
  const llm = deps.llm ?? runToolLoop;

  let reply: string;
  let guard: TurnGuard = "none";
  let turn: Partial<db.TurnRecord> & { mode: "llm" | "rules"; llmInvoked: boolean };
  try {
    const result = await llm({
      system: buildSystemPrompt({ business, lang, today, services, articles }),
      messages: toModelMessages(history),
      tools: buildToolSet(ctx),
      maxToolRounds: MAX_TOOL_ROUNDS,
      thinkingLevel: env().WA_GEMINI_THINKING_LEVEL,
    });
    reply = result.text;
    turn = {
      mode: "llm",
      llmInvoked: true,
      provider: result.provider,
      model: result.model,
      fallbackReason: result.fallbackReason,
      tokensIn: result.usage.inputTokens,
      tokensOut: result.usage.outputTokens,
    };
    const { bookings } = await db.getBookings(guestSessionId);
    const problem = checkReply(reply, { currency: business.currency, services, articles, bookings, bookedNow: ctx.booked, today });
    if (problem) {
      console.warn(`[wa-agent] reply replaced: ${problem}`);
      reply = safeReply(problem, services, lang, business, bookings, (await db.getLead(guestSessionId)) ?? {});
      guard = "output_corrected";
    }
  } catch (err) {
    if (!(err instanceof NoLlmConfiguredError || err instanceof LlmUnavailableError)) throw err;
    const openMessages = await db.openCustomerMessages(guestSessionId);
    // A provider may have used up the tool budget before failing; the rules get their own.
    ctx.calls = 0;
    // If a provider committed the booking and then failed, confirm that booking instead of starting over.
    reply = ctx.booked
      ? copy.bookingRecovered
      : await runRules({ text, lang, today, services, articles, openMessages, lastReply, knownName: lead.name, knownAddress: lead.address, knownPhone: lead.phone, visit }, ctx);
    turn = {
      mode: "rules",
      llmInvoked: err instanceof LlmUnavailableError,
      provider: "rules",
      model: "deterministic-rules-v1",
      fallbackReason: err instanceof LlmUnavailableError ? err.reasons.join(", ") : undefined,
    };
  }

  // Safety net: complaints and "I want a human" always reach a person.
  const calledTool = ctx.events.some((e) => e.tool === "request_human_handoff" && e.ok);
  // Nobody but a person can change a booking, and the plumber would drive to the old address.
  const booked = (visit.address || visit.phone || visit.streetOnly) && !ctx.booked && CORRECTION.test(text) ? (await db.getBookings(guestSessionId)).bookings : [];
  const moved = booked.length > 0 && booked.every((b) => !staysAt(b.address ?? "", visit) || (visit.phone && b.phone !== visit.phone)) && (await db.openCustomerMessages(guestSessionId)).length === 1;
  const need = handoffNeed(withoutContact(text, visit, lastReply), business.id) ?? (moved ? "human_request" : null);
  if (need) {
    if (!calledTool) {
      await db.transitionConversation(guestSessionId, "request_handoff", handoffReason(need, text, lang, business.id));
      reply = handoffReply(need, text, lang, business.id);
    }
  } else if (turn.mode === "llm" && !calledTool && promisesAdmin(reply)) {
    // The model said an admin will follow up but did not call the tool: make the promise true.
    await db.transitionConversation(guestSessionId, "request_handoff", handoffReason("promised", text, lang, business.id));
  }

  if (asksIfBot(text)) reply = withDisclosure(reply, copy.disclosure);

  // A committed booking must always reach the customer with its code.
  const committed = ctx.events.findLast((e) => e.tool === "create_booking" && e.ok)?.result as { booking_code?: string } | undefined;
  if (committed?.booking_code && !reply.includes(committed.booking_code)) {
    reply += `\n${lang === "id" ? "Kode booking" : "Booking code"}: ${committed.booking_code}`;
  }

  const posted = await db.insertAiReply(guestSessionId, reply, slotButtons(ctx, lead.name ?? (await db.getLead(guestSessionId)).name));
  return finish({ ...turn, guard: posted ? guard : "reply_dropped_human_lock", tools: ctx.events });

  async function finish(t: Partial<db.TurnRecord> & Pick<db.TurnRecord, "mode" | "guard" | "llmInvoked">): Promise<TurnOutcome> {
    const record: db.TurnRecord = { tools: [], ...t, id, latencyMs: Date.now() - started };
    await db.recordTurn(guestSessionId, record);
    return record;
  }
}

function toModelMessages(history: { role: string; body: string }[]): ModelMessage[] {
  const out: ModelMessage[] = history.map((m) =>
    m.role === "customer"
      ? { role: "user", content: wrapCustomerMessage(m.body) }
      : { role: "assistant", content: m.role === "admin" ? `(Admin) ${m.body}` : m.body },
  );
  // Providers expect the conversation to open with the user.
  while (out[0] && out[0].role !== "user") out.shift();
  return out;
}
