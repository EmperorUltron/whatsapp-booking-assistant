import type { ConversationStatus, SystemEvent } from "./schema";

/**
 * The only way a conversation changes status. Each event lists the states it
 * may start from; the SQL UPDATE repeats that list in its WHERE clause, so a
 * race can never produce a transition that is not in this table.
 */
export type ConversationEvent = "request_handoff" | "takeover" | "release" | "resolve" | "customer_reopen";

export interface Transition {
  from: readonly ConversationStatus[];
  to: ConversationStatus;
  event: SystemEvent;
}

export const TRANSITIONS: Record<ConversationEvent, Transition> = {
  request_handoff: { from: ["ai_active"], to: "handoff_requested", event: "handoff_requested" },
  takeover: { from: ["ai_active", "handoff_requested", "resolved"], to: "human_active", event: "human_active" },
  release: { from: ["human_active", "handoff_requested"], to: "ai_active", event: "ai_resumed" },
  resolve: { from: ["ai_active", "handoff_requested", "human_active"], to: "resolved", event: "resolved" },
  customer_reopen: { from: ["resolved"], to: "ai_active", event: "reopened" },
};

export function nextStatus(current: ConversationStatus, event: ConversationEvent): ConversationStatus | null {
  const t = TRANSITIONS[event];
  return t.from.includes(current) ? t.to : null;
}

/** The Human Takeover Lock: while true, no code path may call the LLM or post an AI message. */
export function aiLocked(status: ConversationStatus): boolean {
  return status === "human_active";
}
