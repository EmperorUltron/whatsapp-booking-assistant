import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { env } from "./env";

/**
 * Thin client for Meta's WhatsApp Cloud API: signature check, webhook parsing,
 * sending. No database and no business rules, so other projects can copy it.
 * Never logs tokens, phone numbers or message text.
 */

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Meta signs the raw request bytes with the app secret. Parse the body only after this returns true. */
export function verifySignature(raw: Buffer, header: string | null, appSecret: string): boolean {
  if (!header) return false;
  return safeEqual(header, `sha256=${createHmac("sha256", appSecret).update(raw).digest("hex")}`);
}

/**
 * Since 2026 people can hide their number behind a username. Meta then leaves
 * out the phone and sends only a business-scoped user id, so either may be missing.
 */
export interface Contact {
  phone: string | null;
  userId: string | null;
}

export interface InboundMessage {
  wamid: string;
  contact: Contact;
  /** Text and button taps carry text; other kinds (image, audio, ...) carry only their name. */
  kind: "text" | "unsupported";
  text: string;
}

export interface StatusUpdate {
  wamid: string;
  status: "sent" | "delivered" | "read" | "failed";
  errorCode: number | null;
  /** The id we attached when sending. */
  ref: string | null;
}

const phone = z.string().regex(/^\d{6,15}$/);
const userId = z.string().regex(/^[A-Z]{2}\.[A-Za-z0-9.]{1,140}$/);

const messageSchema = z.object({
  id: z.string().min(1).max(256),
  from: phone.optional(),
  from_user_id: userId.optional(),
  group_id: z.string().optional(),
  type: z.string(),
  text: z.object({ body: z.string() }).optional(),
  button: z.object({ text: z.string() }).optional(),
  interactive: z.object({ button_reply: z.object({ id: z.string(), title: z.string() }).optional() }).optional(),
});

const statusSchema = z.object({
  id: z.string().min(1).max(256),
  status: z.enum(["sent", "delivered", "read", "failed"]),
  errors: z.array(z.object({ code: z.number().int() })).optional(),
  biz_opaque_callback_data: z.string().optional(),
});

const payloadSchema = z.object({
  object: z.literal("whatsapp_business_account"),
  entry: z.array(
    z.object({
      changes: z.array(
        z.object({
          field: z.string(),
          value: z.object({
            metadata: z.object({ phone_number_id: z.string() }).optional(),
            messages: z.array(z.unknown()).optional(),
            statuses: z.array(z.unknown()).optional(),
          }),
        }),
      ),
    }),
  ),
});

/** Kinds a customer sends on purpose. Reactions, system notices and unknown kinds need no answer. */
const UNSUPPORTED = new Set(["image", "audio", "video", "document", "sticker", "location", "contacts"]);

/** Keeps only what is addressed to our own number. A malformed item is skipped, not fatal for the batch. */
export function parseWebhook(json: unknown, phoneNumberId: string): { messages: InboundMessage[]; statuses: StatusUpdate[] } {
  const messages: InboundMessage[] = [];
  const statuses: StatusUpdate[] = [];
  const payload = payloadSchema.safeParse(json);
  if (!payload.success) return { messages, statuses };

  for (const { field, value } of payload.data.entry.flatMap((e) => e.changes)) {
    if (field !== "messages" || value.metadata?.phone_number_id !== phoneNumberId) continue;
    for (const raw of value.messages ?? []) {
      const m = messageSchema.safeParse(raw).data;
      if (!m || m.group_id || !(m.from || m.from_user_id)) continue;
      const contact = { phone: m.from ?? null, userId: m.from_user_id ?? null };
      // Our reply buttons carry the full sentence in their id; to the agent a tap is just typed text.
      const text = (m.text?.body ?? m.interactive?.button_reply?.id ?? m.button?.text ?? "").trim();
      if (text) messages.push({ wamid: m.id, contact, kind: "text", text });
      else if (UNSUPPORTED.has(m.type)) messages.push({ wamid: m.id, contact, kind: "unsupported", text: m.type });
    }
    for (const raw of value.statuses ?? []) {
      const s = statusSchema.safeParse(raw).data;
      if (s) statuses.push({ wamid: s.id, status: s.status, errorCode: s.errors?.[0]?.code ?? null, ref: s.biz_opaque_callback_data ?? null });
    }
  }
  return { messages, statuses };
}

export type SendResult = { ok: true; wamid: string } | { ok: false; errorCode: number | null };

const SEND_TIMEOUT_MS = 10_000;
const RETRY_DELAY_MS = 1_000;

async function post(body: Record<string, unknown>): Promise<{ status: number; json: unknown }> {
  const e = env();
  const res = await fetch(`https://graph.facebook.com/${e.WHATSAPP_GRAPH_VERSION}/${e.WHATSAPP_PHONE_NUMBER_ID}/messages`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${e.WHATSAPP_ACCESS_TOKEN}` },
    body: JSON.stringify({ messaging_product: "whatsapp", ...body }),
    signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
  });
  return { status: res.status, json: await res.json().catch(() => null) };
}

const sentSchema = z.object({ messages: z.array(z.object({ id: z.string() })).min(1) });
const errorSchema = z.object({ error: z.object({ code: z.number().int() }) });

// Meta's documented limits for reply buttons.
const MAX_TEXT = 4096;
const MAX_BUTTON_BODY = 1024;
const MAX_BUTTONS = 3;
const MAX_BUTTON_TITLE = 20;
const MAX_BUTTON_ID = 256;

export async function sendWhatsApp(to: Contact, m: { text: string; buttons?: { label: string; text: string }[]; ref?: string }): Promise<SendResult> {
  const buttons = m.buttons ?? [];
  const useButtons =
    buttons.length > 0 &&
    buttons.length <= MAX_BUTTONS &&
    m.text.length <= MAX_BUTTON_BODY &&
    buttons.every((b) => b.label.length <= MAX_BUTTON_TITLE && b.text.length <= MAX_BUTTON_ID);
  const body = {
    recipient_type: "individual",
    ...(to.phone ? { to: to.phone } : { recipient: to.userId }),
    ...(m.ref ? { biz_opaque_callback_data: m.ref } : {}),
    ...(useButtons
      ? {
          type: "interactive",
          interactive: {
            type: "button",
            body: { text: m.text },
            action: { buttons: buttons.map((b) => ({ type: "reply", reply: { id: b.text, title: b.label } })) },
          },
        }
      : { type: "text", text: { body: m.text.slice(0, MAX_TEXT) } }),
  };

  for (let attempt = 1; ; attempt++) {
    try {
      const { status, json } = await post(body);
      const sent = sentSchema.safeParse(json);
      if (status < 300 && sent.success) return { ok: true, wamid: sent.data.messages[0]!.id };
      const errorCode = errorSchema.safeParse(json).data?.error.code ?? null;
      console.warn(`[whatsapp] send refused: http ${status}, code ${errorCode}`);
      // Refused means not sent, so one retry is safe when Meta is busy.
      if (attempt === 1 && (status === 429 || status >= 500)) {
        await new Promise((r) => setTimeout(r, RETRY_DELAY_MS));
        continue;
      }
      return { ok: false, errorCode };
    } catch (err) {
      // A timeout may have been delivered after all. Not retried: a missing reply is visible, a double one is confusing.
      console.warn("[whatsapp] send failed:", err instanceof Error ? err.name : "unknown");
      return { ok: false, errorCode: null };
    }
  }
}

/** Blue ticks plus "typing..." while the agent works. Cosmetic, so failures are ignored. */
export async function markReadAndTyping(wamid: string): Promise<void> {
  await post({ status: "read", message_id: wamid, typing_indicator: { type: "text" } }).catch(() => undefined);
}
