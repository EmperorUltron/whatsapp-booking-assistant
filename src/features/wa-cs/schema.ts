import { z } from "zod";

/** Domain types and request/tool schemas. Safe to import from client code (no server modules). */

export const MAX_MESSAGE_CHARS = 400;
export const MAX_ADMIN_REPLY_CHARS = 600;
export const MAX_TOOL_ROUNDS = 3;
/** Second cap: a model may ask for several tools in one round, and a provider fallback restarts the turn. */
export const MAX_TOOL_CALLS_PER_TURN = 8;
export const BOOKING_DAYS = 5;

export type Lang = "id" | "en";
/** A team with its own calendar; businesses.ts lists which ones a business has. */
export type Resource = string;
export type ConversationStatus = "ai_active" | "handoff_requested" | "human_active" | "resolved";
export type Urgency = "low" | "medium" | "high";
export type Period = "morning" | "afternoon" | "evening";
export type SystemEvent = "handoff_requested" | "human_active" | "ai_resumed" | "resolved" | "reopened";

const langSchema = z.enum(["id", "en"]).default("id");

export const sendRequestSchema = z.strictObject({
  text: z.string().trim().min(1).max(MAX_MESSAGE_CHARS),
  lang: langSchema,
  turnstileToken: z.string().max(4096).optional(),
});
export const adminReplySchema = z.strictObject({ text: z.string().trim().min(1).max(MAX_ADMIN_REPLY_CHARS) });
export const handoffSchema = z.strictObject({ action: z.enum(["takeover", "release", "resolve"]) });
export const linkActionSchema = z.strictObject({ action: z.enum(["create", "unlink"]) });
export const emptyBodySchema = z.strictObject({});

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const serviceId = z.string().regex(/^[a-z0-9-]{2,40}$/);
/** Letters, spaces, apostrophes, dots, hyphens: enough for a person's name, useless for injected instructions. */
export const personName = z.string().trim().min(2).max(60).regex(/^[\p{L}][\p{L}\p{M}'’. -]*$/u);

export const toolInputs = {
  list_services_and_prices: z.strictObject({}),
  check_available_slots: z.strictObject({
    service_id: serviceId.describe("Service id from the service list"),
    date: isoDate.describe("Date as YYYY-MM-DD"),
    period: z.enum(["morning", "afternoon", "evening"]).nullish().describe("Only if the customer asked for a part of the day"),
  }),
  create_booking: z.strictObject({
    service_id: serviceId,
    date: isoDate,
    time: z.string().regex(/^\d{2}:\d{2}$/).describe("Start time as HH:MM, exactly as returned by check_available_slots"),
    customer_name: personName.describe("Name the customer gave in this chat"),
  }),
  update_lead_profile: z.strictObject({
    name: personName.nullish(),
    service_interest: z.string().trim().max(80).nullish(),
    urgency: z.enum(["low", "medium", "high"]).nullish(),
    preferred_time: z.string().trim().max(80).nullish(),
    lead_score: z.number().int().min(0).max(100).describe("0 = just asking, 100 = ready to book now"),
  }),
  request_human_handoff: z.strictObject({
    reason: z.string().trim().min(3).max(200).describe("One-sentence summary for the admin"),
  }),
} as const;

/** Extra fields for a business that goes to the customer. visit.ts checks them; here they are only bounded. */
const visitFields = {
  address: z.string().trim().max(160).nullish().describe("Street address ending in the suburb, as the customer gave it, e.g. 12 Paperbark Lane, Newtown"),
  phone: z.string().trim().max(30).nullish().describe("Australian phone number the customer gave"),
};
const visitInputs = {
  create_booking: toolInputs.create_booking.extend(visitFields),
  update_lead_profile: toolInputs.update_lead_profile.extend(visitFields),
};

export type ToolName = keyof typeof toolInputs;
export type ToolInput<N extends ToolName> = z.infer<(typeof toolInputs)[N]> & (N extends keyof typeof visitInputs ? { address?: string | null; phone?: string | null } : unknown);

/** What the model may pass. A business without visits has no field for an address or a phone number. */
export const toolSchema = (name: ToolName, visits: boolean): z.ZodType<unknown> => (visits && name in visitInputs ? visitInputs[name as keyof typeof visitInputs] : toolInputs[name]);

export interface Service {
  id: string;
  resource: Resource;
  nameId: string;
  nameEn: string;
  /** Whole units of the business's currency. */
  price: number;
  durationMin: number;
  noteId: string;
  noteEn: string;
  aliases: string[];
}

export interface Article {
  id: string;
  titleId: string;
  titleEn: string;
  bodyId: string;
  bodyEn: string;
}

export interface Lead {
  name: string | null;
  interest: string | null;
  urgency: Urgency | null;
  preferredTime: string | null;
  /** Only for a business that visits its customers. */
  address: string | null;
  phone: string | null;
  score: number;
}

export interface QuickReply {
  label: string;
  text: string;
}

export type DeliveryStatus = "queued" | "sending" | "sent" | "delivered" | "read" | "failed";

/** What happened to a reply on its way to the paired WhatsApp number. errorCode is Meta's. */
export interface Delivery {
  status: DeliveryStatus;
  errorCode: number | null;
}

export interface WhatsAppLink {
  code: string;
  /** wa.me link with the code filled in, when the business number is configured. */
  url: string | null;
  expiresAt: string;
}

export interface ChatMessage {
  id: number;
  role: "customer" | "ai" | "admin" | "system";
  body: string;
  event: SystemEvent | null;
  buttons: QuickReply[];
  createdAt: string;
  /** Null for the web simulator. */
  delivery: Delivery | null;
}

export interface ConversationView {
  status: ConversationStatus;
  lead: Lead;
  handoffReason: string | null;
  createdAt: string;
}

export interface ToolEventView {
  tool: string;
  args: unknown;
  result: unknown;
  ok: boolean;
  durationMs: number;
}

export type TurnGuard = "none" | "human_lock" | "injection_blocked" | "output_corrected" | "safety_reply" | "reply_dropped_human_lock";

export interface TurnView {
  id: string;
  createdAt: string;
  mode: "llm" | "rules" | "blocked" | "locked";
  provider: string | null;
  model: string | null;
  fallbackReason: string | null;
  latencyMs: number;
  llmInvoked: boolean;
  guard: TurnGuard;
  tokensIn: number;
  tokensOut: number;
  tools: ToolEventView[];
}

export interface Snapshot {
  rev: number;
  sessionLabel: string;
  /** Set while this sandbox is paired with a WhatsApp number; label shows the last digits only. */
  whatsapp: { label: string } | null;
  conversation: ConversationView;
  messages: ChatMessage[];
  turns: TurnView[];
}

export interface BookingView {
  code: string;
  customerName: string;
  address: string | null;
  phone: string | null;
  serviceId: string;
  resource: Resource;
  serviceNameId: string;
  serviceNameEn: string;
  price: number;
  date: string;
  time: string;
  status: "confirmed";
  createdAt: string;
}

export interface SlotView {
  resource: Resource;
  date: string;
  time: string;
  available: boolean;
}

export interface BookingsPayload {
  bookings: BookingView[];
  slots: SlotView[];
}

export interface RateLimitView {
  limit: number;
  remaining: number;
  backend: "upstash" | "memory";
}
