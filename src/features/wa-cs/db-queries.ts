import { createHash, randomBytes, randomInt } from "node:crypto";
import type { PoolClient } from "pg";
import { query, withTransaction } from "@/lib/core/db";
import { AppError } from "@/lib/core/errors";
import { BUSINESSES, type Business, type BusinessId } from "./businesses";
import { localToday } from "./dates";
import { ensureSlots } from "./seed";
import { aiLocked, TRANSITIONS, type ConversationEvent } from "./state-machine";
import type {
  Article,
  BookingsPayload,
  BookingView,
  ChatMessage,
  ConversationStatus,
  DeliveryStatus,
  Lead,
  QuickReply,
  Resource,
  Service,
  Snapshot,
  SystemEvent,
  TurnGuard,
  TurnView,
  ToolEventView,
  Urgency,
} from "./schema";
import { normalisePhone, servedAddress } from "./visit";

/**
 * Every function that touches visitor data takes guestSessionId and filters
 * on it in SQL. The id comes only from resolveSession(), never from a request
 * body or from the model.
 */

export const SESSION_TTL_HOURS = 24;

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

export async function createSession(businessId: BusinessId): Promise<{ guestSessionId: string; token: string }> {
  const token = randomBytes(32).toString("base64url");
  const business = BUSINESSES[businessId];
  const guestSessionId = await withTransaction(async (c) => {
    // Demo data hygiene: expired sandboxes go away with everything they own.
    await c.query(`DELETE FROM wa_sessions WHERE last_seen_at < now() - make_interval(hours => $1)`, [SESSION_TTL_HOURS]);
    const s = await c.query<{ id: string }>(`INSERT INTO wa_sessions (token_hash, business_id) VALUES ($1, $2) RETURNING id`, [hashToken(token), businessId]);
    const id = s.rows[0]!.id;
    await c.query(`INSERT INTO wa_conversations (guest_session_id) VALUES ($1)`, [id]);
    await ensureSlots(c, id, business, localToday(business.timeZone));
    return id;
  });
  return { guestSessionId, token };
}

/** Cookie token → session id, or null when unknown, expired or opened for another business. Only the hash is stored. */
export async function resolveSession(token: string | undefined, businessId: BusinessId): Promise<string | null> {
  if (!token || token.length > 100) return null;
  const rows = await query<{ id: string }>(
    `SELECT id FROM wa_sessions WHERE token_hash = $1 AND last_seen_at > now() - make_interval(hours => $2) AND business_id = $3`,
    [hashToken(token), SESSION_TTL_HOURS, businessId],
  );
  return rows[0]?.id ?? null;
}

/** Fixed when the sandbox was created: it decides the catalog, the calendar and the wording of every later step. */
export async function businessOf(guestSessionId: string): Promise<Business> {
  const [r] = await query<{ business_id: BusinessId }>(`SELECT business_id FROM wa_sessions WHERE id = $1`, [guestSessionId]);
  if (!r) throw new AppError("session_required", "Session expired. Please reload the page.");
  return BUSINESSES[r.business_id];
}

/** Called when the page (re)opens: extends the session and tops up slots for a new day. */
export async function refreshSession(guestSessionId: string): Promise<void> {
  const business = await businessOf(guestSessionId);
  await withTransaction(async (c) => {
    await c.query(`UPDATE wa_sessions SET last_seen_at = now() WHERE id = $1`, [guestSessionId]);
    await ensureSlots(c, guestSessionId, business, localToday(business.timeZone));
  });
}

export async function deleteSession(guestSessionId: string): Promise<void> {
  await query(`DELETE FROM wa_sessions WHERE id = $1`, [guestSessionId]);
}

// --- shared, read-only catalog -------------------------------------------------

interface ServiceRow {
  id: string;
  resource: Resource;
  name_id: string;
  name_en: string;
  price_idr: number;
  duration_min: number;
  note_id: string;
  note_en: string;
  aliases: string[];
}

const toService = (r: ServiceRow): Service => ({
  id: r.id,
  resource: r.resource,
  nameId: r.name_id,
  nameEn: r.name_en,
  price: r.price_idr,
  durationMin: r.duration_min,
  noteId: r.note_id,
  noteEn: r.note_en,
  aliases: r.aliases,
});

export async function listServices(businessId: BusinessId): Promise<Service[]> {
  const rows = await query<ServiceRow>(
    `SELECT id, resource, name_id, name_en, price_idr, duration_min, note_id, note_en, aliases FROM wa_services WHERE business_id = $1 ORDER BY sort`,
    [businessId],
  );
  if (rows.length === 0) throw new AppError("db_unavailable", "Demo data is not seeded. Run: npm run seed:wa");
  return rows.map(toService);
}

export async function listArticles(businessId: BusinessId): Promise<Article[]> {
  const rows = await query<{ id: string; title_id: string; title_en: string; body_id: string; body_en: string }>(
    `SELECT id, title_id, title_en, body_id, body_en FROM wa_articles WHERE business_id = $1 ORDER BY sort`,
    [businessId],
  );
  return rows.map((r) => ({ id: r.id, titleId: r.title_id, titleEn: r.title_en, bodyId: r.body_id, bodyEn: r.body_en }));
}

// --- conversation ----------------------------------------------------------------

interface ConversationRow {
  id: string;
  status: ConversationStatus;
  handoff_reason: string | null;
  lead_name: string | null;
  lead_interest: string | null;
  lead_urgency: Urgency | null;
  lead_preferred_time: string | null;
  lead_address: string | null;
  lead_phone: string | null;
  lead_score: number;
  rev: string;
  created_at: Date;
}

const CONVERSATION_COLUMNS = `id, status, handoff_reason, lead_name, lead_interest, lead_urgency, lead_preferred_time, lead_address, lead_phone, lead_score, rev, created_at`;

/** Row lock: serializes takeover, AI replies, tool writes and bookings of one conversation. */
async function lockConversation(c: PoolClient, guestSessionId: string): Promise<ConversationRow> {
  const r = await c.query<ConversationRow>(
    `SELECT ${CONVERSATION_COLUMNS} FROM wa_conversations WHERE guest_session_id = $1 FOR UPDATE`,
    [guestSessionId],
  );
  if (!r.rows[0]) throw new AppError("session_required", "Session expired. Please reload the page.");
  return r.rows[0];
}

export const bumpRev = (c: PoolClient, guestSessionId: string) =>
  c.query(`UPDATE wa_conversations SET rev = rev + 1, updated_at = now() WHERE guest_session_id = $1`, [guestSessionId]);

async function insertMessage(
  c: PoolClient,
  conversationId: string,
  guestSessionId: string,
  m: { role: ChatMessage["role"]; body: string; event?: SystemEvent; buttons?: QuickReply[] },
): Promise<number> {
  const r = await c.query<{ id: string }>(
    `INSERT INTO wa_messages (conversation_id, guest_session_id, role, body, event, buttons)
     VALUES ($1,$2,$3,$4,$5,$6::jsonb) RETURNING id`,
    [conversationId, guestSessionId, m.role, m.body, m.event ?? null, JSON.stringify(m.buttons ?? [])],
  );
  const id = Number(r.rows[0]!.id);
  if (m.role === "ai" || m.role === "admin") {
    // Outbox: committed together with the message, so a paired WhatsApp chat never misses a reply.
    await c.query(
      `INSERT INTO wa_deliveries (message_id, guest_session_id)
       SELECT $1, guest_session_id FROM wa_links WHERE guest_session_id = $2 AND linked_at IS NOT NULL`,
      [id, guestSessionId],
    );
  }
  return id;
}

async function applyTransition(
  c: PoolClient,
  conv: ConversationRow,
  guestSessionId: string,
  event: ConversationEvent,
  handoffReason?: string,
): Promise<ConversationStatus | null> {
  const t = TRANSITIONS[event];
  const r = await c.query(
    `UPDATE wa_conversations
        SET status = $2, handoff_reason = COALESCE($4, handoff_reason), rev = rev + 1, updated_at = now()
      WHERE guest_session_id = $1 AND status = ANY($3::text[])`,
    [guestSessionId, t.to, t.from, handoffReason ?? null],
  );
  if (r.rowCount !== 1) return null;
  await insertMessage(c, conv.id, guestSessionId, { role: "system", body: "", event: t.event });
  return t.to;
}

/** Admin buttons and the AI handoff tool both go through here. Null = not allowed from the current state. */
export async function transitionConversation(
  guestSessionId: string,
  event: ConversationEvent,
  handoffReason?: string,
): Promise<ConversationStatus | null> {
  return withTransaction(async (c) => {
    const conv = await lockConversation(c, guestSessionId);
    return applyTransition(c, conv, guestSessionId, event, handoffReason);
  });
}

/** Stores the customer message and returns the status that decides whether the AI may run. */
export async function recordCustomerMessage(guestSessionId: string, text: string): Promise<{ conversationId: string; status: ConversationStatus }> {
  return withTransaction(async (c) => {
    const conv = await lockConversation(c, guestSessionId);
    let status = conv.status;
    if (status === "resolved") status = (await applyTransition(c, conv, guestSessionId, "customer_reopen")) ?? status;
    await insertMessage(c, conv.id, guestSessionId, { role: "customer", body: text });
    await bumpRev(c, guestSessionId);
    return { conversationId: conv.id, status };
  });
}

/**
 * Posts an AI reply unless a human took over while the model was thinking.
 * The check and the insert share one row lock, so a late reply cannot slip in.
 */
export async function insertAiReply(guestSessionId: string, body: string, buttons: QuickReply[]): Promise<boolean> {
  return withTransaction(async (c) => {
    const conv = await lockConversation(c, guestSessionId);
    if (aiLocked(conv.status)) return false;
    await insertMessage(c, conv.id, guestSessionId, { role: "ai", body, buttons });
    await bumpRev(c, guestSessionId);
    return true;
  });
}

/** Admin replies are accepted only after an explicit takeover. */
export async function insertAdminReply(guestSessionId: string, body: string): Promise<boolean> {
  return withTransaction(async (c) => {
    const conv = await lockConversation(c, guestSessionId);
    if (conv.status !== "human_active") return false;
    await insertMessage(c, conv.id, guestSessionId, { role: "admin", body });
    await bumpRev(c, guestSessionId);
    return true;
  });
}

export async function recentHistory(guestSessionId: string, limit: number): Promise<{ role: ChatMessage["role"]; body: string }[]> {
  const rows = await query<{ role: ChatMessage["role"]; body: string }>(
    `SELECT role, body FROM (
       SELECT id, role, body FROM wa_messages
        WHERE guest_session_id = $1 AND role <> 'system' ORDER BY id DESC LIMIT $2
     ) t ORDER BY id`,
    [guestSessionId, limit],
  );
  return rows;
}

/** Customer messages since the last booking, oldest first. Used by the rule-based agent for follow-ups. */
export async function openCustomerMessages(guestSessionId: string): Promise<string[]> {
  const rows = await query<{ body: string }>(
    `SELECT body FROM wa_messages
      WHERE guest_session_id = $1 AND role = 'customer'
        AND created_at > COALESCE((SELECT max(created_at) FROM wa_bookings WHERE guest_session_id = $1), '-infinity')
      ORDER BY id DESC LIMIT 8`,
    [guestSessionId],
  );
  return rows.map((r) => r.body).reverse();
}

const toLead = (r: ConversationRow): Lead => ({
  name: r.lead_name,
  interest: r.lead_interest,
  urgency: r.lead_urgency,
  preferredTime: r.lead_preferred_time,
  address: r.lead_address,
  phone: r.lead_phone,
  score: r.lead_score,
});

export async function getStatus(guestSessionId: string): Promise<ConversationStatus> {
  const [r] = await query<{ status: ConversationStatus }>(`SELECT status FROM wa_conversations WHERE guest_session_id = $1`, [guestSessionId]);
  if (!r) throw new AppError("session_required", "Session expired. Please reload the page.");
  return r.status;
}

export async function getLead(guestSessionId: string): Promise<Lead> {
  const [r] = await query<ConversationRow>(`SELECT ${CONVERSATION_COLUMNS} FROM wa_conversations WHERE guest_session_id = $1`, [guestSessionId]);
  if (!r) throw new AppError("session_required", "Session expired. Please reload the page.");
  return toLead(r);
}

/** Everything the customer wrote, to tell their own details from ones a model made up. */
export async function customerMessages(guestSessionId: string): Promise<string[]> {
  const rows = await query<{ body: string }>(`SELECT body FROM wa_messages WHERE guest_session_id = $1 AND role = 'customer' ORDER BY id`, [guestSessionId]);
  return rows.map((r) => r.body);
}

/** Merges: null or missing fields keep the stored value. An empty address clears it. */
export async function updateLead(
  guestSessionId: string,
  p: { name?: string | null; interest?: string | null; urgency?: Urgency | null; preferredTime?: string | null; address?: string | null; phone?: string | null; score?: number },
): Promise<Lead | null> {
  return withTransaction(async (c) => {
    const conv = await lockConversation(c, guestSessionId);
    if (aiLocked(conv.status)) return null;
    const r = await c.query<ConversationRow>(
      `UPDATE wa_conversations SET
         lead_name = COALESCE($2, lead_name), lead_interest = COALESCE($3, lead_interest),
         lead_urgency = COALESCE($4, lead_urgency), lead_preferred_time = COALESCE($5, lead_preferred_time),
         lead_score = COALESCE($6, lead_score), lead_address = NULLIF(COALESCE($7, lead_address), ''), lead_phone = COALESCE($8, lead_phone), rev = rev + 1, updated_at = now()
       WHERE guest_session_id = $1 RETURNING ${CONVERSATION_COLUMNS}`,
      [guestSessionId, p.name ?? null, p.interest ?? null, p.urgency ?? null, p.preferredTime ?? null, p.score ?? null, p.address ?? null, p.phone ?? null],
    );
    return toLead(r.rows[0]!);
  });
}

// --- slots and bookings --------------------------------------------------------

export async function slotsFor(guestSessionId: string, resource: Resource, date: string): Promise<{ time: string; available: boolean }[]> {
  const { timeZone } = await businessOf(guestSessionId);
  return query<{ time: string; available: boolean }>(
    `SELECT slot_time AS time, status = 'available' AS available FROM wa_slots
      WHERE guest_session_id = $1 AND resource = $2 AND slot_date = $3::date AND slot_date > $4::date
      ORDER BY slot_time`,
    [guestSessionId, resource, date, localToday(timeZone)],
  );
}

export type BookingResult =
  | { ok: true; bookingCode: string; service: Service; date: string; time: string; customerName: string; address: string | null; phone: string | null; repeated: boolean }
  | { ok: false; reason: "slot_taken" | "slot_not_found" | "unknown_service" | "human_takeover" | "missing_visit_details" };

const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export const BOOKING_CODE_PATTERN = new RegExp(`\\b(?:${Object.values(BUSINESSES).map((b) => b.codePrefix).join("|")})-[A-Z0-9]{6}\\b`, "g");
const newBookingCode = (b: Business) => `${b.codePrefix}-${Array.from({ length: 6 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join("")}`;

/**
 * Atomic booking. The conditional UPDATE is the availability check: only one
 * transaction can flip a slot from available to booked, and UNIQUE
 * (guest_session_id, slot_id) backs it up. The price is read from the
 * catalog here; callers cannot pass one.
 */
export async function createBooking(
  guestSessionId: string,
  p: { serviceId: string; date: string; time: string; customerName: string; address?: string | null; phone?: string | null },
): Promise<BookingResult> {
  const business = await businessOf(guestSessionId);
  const today = localToday(business.timeZone);
  const address = business.visit ? servedAddress(p.address ?? "", business.visit.suburbs) : null;
  const phone = business.visit ? normalisePhone(p.phone ?? "") : null;
  return withTransaction(async (c) => {
    const s = await c.query<ServiceRow>(
      `SELECT id, resource, name_id, name_en, price_idr, duration_min, note_id, note_en, aliases FROM wa_services WHERE id = $1 AND business_id = $2`,
      [p.serviceId, business.id],
    );
    if (!s.rows[0]) return { ok: false, reason: "unknown_service" };
    const service = toService(s.rows[0]);
    // Nobody can drive to a booking without an address in a covered suburb, whoever asks for it.
    if (business.visit && (!address || !phone)) return { ok: false, reason: "missing_visit_details" };

    const conv = await lockConversation(c, guestSessionId);
    if (aiLocked(conv.status)) return { ok: false, reason: "human_takeover" };

    const slotKey = [guestSessionId, service.resource, p.date, p.time];
    const taken = await c.query<{ id: string }>(
      `UPDATE wa_slots SET status = 'booked'
        WHERE guest_session_id = $1 AND resource = $2 AND slot_date = $3::date AND slot_time = $4
          AND status = 'available' AND slot_date > $5::date
        RETURNING id`,
      [...slotKey, today],
    );

    if (!taken.rows[0]) {
      // Same person repeating the same booking (a retry or an LLM fallback): return the existing code.
      const own = await c.query<{ booking_code: string; customer_address: string | null; customer_phone: string | null }>(
        `SELECT b.booking_code, b.customer_address, b.customer_phone FROM wa_bookings b JOIN wa_slots s ON s.id = b.slot_id AND s.guest_session_id = b.guest_session_id
          WHERE b.guest_session_id = $1 AND s.resource = $2 AND s.slot_date = $3::date AND s.slot_time = $4
            AND b.service_id = $5 AND lower(b.customer_name) = lower($6)`,
        [...slotKey, service.id, p.customerName],
      );
      if (own.rows[0]) {
        return { ok: true, bookingCode: own.rows[0].booking_code, service, date: p.date, time: p.time, customerName: p.customerName, address: own.rows[0].customer_address, phone: own.rows[0].customer_phone, repeated: true };
      }
      const exists = await c.query(
        `SELECT 1 FROM wa_slots WHERE guest_session_id = $1 AND resource = $2 AND slot_date = $3::date AND slot_time = $4 AND slot_date > $5::date`,
        [...slotKey, today],
      );
      return { ok: false, reason: exists.rowCount ? "slot_taken" : "slot_not_found" };
    }

    const b = await c.query<{ booking_code: string }>(
      `INSERT INTO wa_bookings (guest_session_id, slot_id, service_id, customer_name, price_idr, booking_code, customer_address, customer_phone)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING booking_code`,
      [guestSessionId, taken.rows[0].id, service.id, p.customerName, service.price, newBookingCode(business), address, phone],
    );
    await bumpRev(c, guestSessionId);
    return { ok: true, bookingCode: b.rows[0]!.booking_code, service, date: p.date, time: p.time, customerName: p.customerName, address, phone, repeated: false };
  });
}

export async function getBookings(guestSessionId: string): Promise<BookingsPayload> {
  const { timeZone } = await businessOf(guestSessionId);
  const [bookings, slots] = await Promise.all([
    query<{
      booking_code: string; customer_name: string; service_id: string; resource: Resource; name_id: string; name_en: string;
      price_idr: number; customer_address: string | null; customer_phone: string | null; slot_date: string; slot_time: string; status: "confirmed"; created_at: Date;
    }>(
      `SELECT b.booking_code, b.customer_name, b.service_id, s.resource, v.name_id, v.name_en, b.price_idr, b.customer_address, b.customer_phone,
              s.slot_date::text AS slot_date, s.slot_time, b.status, b.created_at
         FROM wa_bookings b
         JOIN wa_slots s ON s.id = b.slot_id AND s.guest_session_id = b.guest_session_id
         JOIN wa_services v ON v.id = b.service_id
        WHERE b.guest_session_id = $1 ORDER BY b.created_at DESC`,
      [guestSessionId],
    ),
    query<{ resource: Resource; date: string; time: string; available: boolean }>(
      `SELECT resource, slot_date::text AS date, slot_time AS time, status = 'available' AS available
         FROM wa_slots WHERE guest_session_id = $1 AND slot_date > $2::date ORDER BY slot_date, slot_time, resource`,
      [guestSessionId, localToday(timeZone)],
    ),
  ]);
  return {
    bookings: bookings.map(
      (b): BookingView => ({
        code: b.booking_code,
        customerName: b.customer_name,
        address: b.customer_address,
        phone: b.customer_phone,
        serviceId: b.service_id,
        resource: b.resource,
        serviceNameId: b.name_id,
        serviceNameEn: b.name_en,
        price: b.price_idr,
        date: b.slot_date,
        time: b.slot_time,
        status: b.status,
        createdAt: b.created_at.toISOString(),
      }),
    ),
    slots,
  };
}

// --- trace and polling -----------------------------------------------------------

export interface TurnRecord {
  id: string;
  mode: TurnView["mode"];
  provider?: string;
  model?: string;
  fallbackReason?: string;
  latencyMs: number;
  llmInvoked: boolean;
  guard: TurnGuard;
  tokensIn?: number;
  tokensOut?: number;
  tools: ToolEventView[];
}

export async function recordTurn(guestSessionId: string, t: TurnRecord): Promise<void> {
  await withTransaction(async (c) => {
    await c.query(
      `INSERT INTO wa_turns (id, guest_session_id, mode, provider, model, fallback_reason, latency_ms, llm_invoked, guard, tokens_in, tokens_out, tools)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb)`,
      [t.id, guestSessionId, t.mode, t.provider ?? null, t.model ?? null, t.fallbackReason ?? null, t.latencyMs, t.llmInvoked, t.guard, t.tokensIn ?? 0, t.tokensOut ?? 0, JSON.stringify(t.tools)],
    );
    await bumpRev(c, guestSessionId);
  });
}

/** One indexed read when nothing changed; the full snapshot only when `rev` moved. */
export async function getSnapshot(guestSessionId: string, knownRev?: number): Promise<Snapshot | { rev: number; unchanged: true }> {
  const [conv] = await query<ConversationRow>(`SELECT ${CONVERSATION_COLUMNS} FROM wa_conversations WHERE guest_session_id = $1`, [guestSessionId]);
  if (!conv) throw new AppError("session_required", "Session expired. Please reload the page.");
  const rev = Number(conv.rev);
  if (knownRev === rev) return { rev, unchanged: true };

  const [messages, links, turns] = await Promise.all([
    query<{
      id: string; role: ChatMessage["role"]; body: string; event: SystemEvent | null; buttons: QuickReply[]; created_at: Date;
      delivery: DeliveryStatus | null; error_code: number | null;
    }>(
      `SELECT t.id, t.role, t.body, t.event, t.buttons, t.created_at, d.status AS delivery, d.error_code FROM (
         SELECT * FROM wa_messages WHERE guest_session_id = $1 ORDER BY id DESC LIMIT 150
       ) t LEFT JOIN wa_deliveries d ON d.message_id = t.id ORDER BY t.id`,
      [guestSessionId],
    ),
    query<{ tail: string | null }>(
      `SELECT right(wa_phone, 4) AS tail FROM wa_links WHERE guest_session_id = $1 AND linked_at IS NOT NULL`,
      [guestSessionId],
    ),
    query<{
      id: string; mode: TurnView["mode"]; provider: string | null; model: string | null; fallback_reason: string | null; latency_ms: number;
      llm_invoked: boolean; guard: TurnGuard; tokens_in: number; tokens_out: number; tools: ToolEventView[]; created_at: Date;
    }>(
      `SELECT id, mode, provider, model, fallback_reason, latency_ms, llm_invoked, guard, tokens_in, tokens_out, tools, created_at
         FROM wa_turns WHERE guest_session_id = $1 ORDER BY created_at DESC LIMIT 8`,
      [guestSessionId],
    ),
  ]);
  return {
    rev,
    sessionLabel: guestSessionId.slice(0, 8),
    whatsapp: links[0] ? { label: links[0].tail ? `•••• ${links[0].tail}` : "WhatsApp" } : null,
    conversation: { status: conv.status, lead: toLead(conv), handoffReason: conv.handoff_reason, createdAt: conv.created_at.toISOString() },
    messages: messages.map((m) => ({ id: Number(m.id), role: m.role, body: m.body, event: m.event, buttons: m.buttons, createdAt: m.created_at.toISOString(), delivery: m.delivery ? { status: m.delivery, errorCode: m.error_code } : null })),
    turns: turns.map((t) => ({
      id: t.id,
      createdAt: t.created_at.toISOString(),
      mode: t.mode,
      provider: t.provider,
      model: t.model,
      fallbackReason: t.fallback_reason,
      latencyMs: t.latency_ms,
      llmInvoked: t.llm_invoked,
      guard: t.guard,
      tokensIn: t.tokens_in,
      tokensOut: t.tokens_out,
      tools: t.tools,
    })),
  };
}
