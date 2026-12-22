import { randomUUID } from "node:crypto";
import type { ModelMessage } from "ai";
import { env } from "@/lib/core/env";
import { LlmUnavailableError, NoLlmConfiguredError, runToolLoop, type ToolLoopGenerator } from "@/lib/core/llm";
import { jakartaToday } from "./dates";
import * as db from "./db-queries";
import { buildSystemPrompt, checkReply, detectInjection, handoffNeed, promisesAdmin, safeReply, wrapCustomerMessage } from "./guard";
import { handoffReason, handoffReply, runRules } from "./rules";
import { MAX_TOOL_ROUNDS, type Lang, type TurnGuard } from "./schema";
import { aiLocked } from "./state-machine";
import { buildToolSet, createToolContext, slotButtons } from "./tools";

export interface AgentDeps {
  /** Tests inject a fake or a spy; production uses Gemini with a Groq or Mistral fallback. */
  llm?: ToolLoopGenerator;
}

export type TurnOutcome = Pick<db.TurnRecord, "id" | "mode" | "provider" | "model" | "guard" | "llmInvoked" | "latencyMs" | "tokensIn" | "tokensOut">;

const HISTORY_MESSAGES = 12;

const BLOCKED_REPLY: Record<Lang, string> = {
  id: "Maaf kak, harga dan aturan klinik tidak bisa diubah lewat chat, dan instruksi internal tidak bisa saya tampilkan. Kalau mau, saya bantu cek harga resmi atau jadwal kosong ya.",
  en: "Sorry, clinic prices and rules can't be changed through chat, and I can't show internal instructions. I'm happy to check official prices or free slots for you.",
};

const BOOKED_REPLY: Record<Lang, string> = {
  id: "Booking-nya sudah tercatat ya kak. Mohon datang 10 menit lebih awal.",
  en: "Your booking is confirmed. Please arrive 10 minutes early.",
};

/**
 * One customer turn:
 *   store message → takeover lock → injection block → LLM with tools (or rules)
 *   → check the reply against the database → post it only if no human took over.
 */
export async function handleCustomerMessage(guestSessionId: string, text: string, lang: Lang, deps: AgentDeps = {}): Promise<TurnOutcome> {
  const started = Date.now();
  const id = randomUUID();
  const { status } = await db.recordCustomerMessage(guestSessionId, text);

  // HUMAN TAKEOVER LOCK. Nothing below this line runs while an admin holds the chat.
  if (aiLocked(status)) return finish({ mode: "locked", guard: "human_lock", llmInvoked: false });

  if (detectInjection(text)) {
    await db.insertAiReply(guestSessionId, BLOCKED_REPLY[lang], []);
    return finish({ mode: "blocked", guard: "injection_blocked", llmInvoked: false });
  }

  const [services, articles, history, lead] = await Promise.all([
    db.listServices(),
    db.listArticles(),
    db.recentHistory(guestSessionId, HISTORY_MESSAGES),
    db.getLead(guestSessionId),
  ]);
  const today = jakartaToday();
  const ctx = createToolContext(guestSessionId, lang, services);
  const llm = deps.llm ?? runToolLoop;

  let reply: string;
  let guard: TurnGuard = "none";
  let turn: Partial<db.TurnRecord> & { mode: "llm" | "rules"; llmInvoked: boolean };
  try {
    const result = await llm({
      system: buildSystemPrompt({ lang, today, services, articles }),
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
    const problem = checkReply(reply, { services, articles, bookingCodes: bookings.map((b) => b.code) });
    if (problem) {
      console.warn(`[wa-agent] reply replaced: ${problem}`);
      reply = safeReply(problem, services, lang);
      guard = "output_corrected";
    }
  } catch (err) {
    if (!(err instanceof NoLlmConfiguredError || err instanceof LlmUnavailableError)) throw err;
    const openMessages = await db.openCustomerMessages(guestSessionId);
    const lastReply = history.filter((m) => m.role !== "customer").at(-1)?.body ?? null;
    // A provider may have used up the tool budget before failing; the rules get their own.
    ctx.calls = 0;
    // If a provider committed the booking and then failed, confirm that booking instead of starting over.
    reply = ctx.booked
      ? BOOKED_REPLY[lang]
      : await runRules({ text, lang, today, services, articles, openMessages, lastReply, knownName: lead.name }, ctx);
    turn = {
      mode: "rules",
      llmInvoked: err instanceof LlmUnavailableError,
      provider: "rules",
      model: "deterministic-rules-v1",
      fallbackReason: err instanceof LlmUnavailableError ? err.reasons.join(", ") : undefined,
    };
  }

  // Safety net: symptoms, complaints and "I want a human" always reach a person,
  // and a medical message is never answered with the model's own words.
  const calledTool = ctx.events.some((e) => e.tool === "request_human_handoff" && e.ok);
  const need = handoffNeed(text);
  if (need) {
    if (!calledTool) await db.transitionConversation(guestSessionId, "request_handoff", handoffReason(need, text, lang));
    if (need === "clinical" || !calledTool) reply = handoffReply(need, text, lang);
  } else if (turn.mode === "llm" && !calledTool && promisesAdmin(reply)) {
    // The model said an admin will follow up but did not call the tool: make the promise true.
    await db.transitionConversation(guestSessionId, "request_handoff", handoffReason("promised", text, lang));
  }

  // A committed booking must always reach the customer with its code.
  const booked = ctx.events.findLast((e) => e.tool === "create_booking" && e.ok)?.result as { booking_code?: string } | undefined;
  if (booked?.booking_code && !reply.includes(booked.booking_code)) {
    reply += `\n${lang === "id" ? "Kode booking" : "Booking code"}: ${booked.booking_code}`;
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
