import { createHash, randomInt } from "node:crypto";
import type { PoolClient } from "pg";
import { query, withTransaction } from "@/lib/core/db";
import { env } from "@/lib/core/env";
import { checkRateLimit } from "@/lib/core/rate-limit";
import { markReadAndTyping, sendWhatsApp, type Contact, type InboundMessage, type StatusUpdate } from "@/lib/core/whatsapp-cloud";
import { handleCustomerMessage, type AgentDeps } from "./agent";
import { speaks, type Business } from "./businesses";
import * as db from "./db-queries";
import type { Lang, QuickReply, WhatsAppLink } from "./schema";
import { aiLocked } from "./state-machine";

/**
 * WhatsApp channel for the demo.
 *
 * A visitor's sandbox is paired with their own WhatsApp by a one-time code that
 * they send from the phone. That proves the phone is theirs, and keeps every
 * real chat inside the sandbox of the person who paired it: the public page can
 * never show someone else's number or messages. Senders without a pairing get
 * one fixed instruction and never reach the LLM.
 */

const CODE_TTL_MINUTES = 15;
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const CODE_PATTERN = /\bDEMO-[A-Z0-9]{8}\b/i;
const UNLINK_PATTERN = /^\s*(putus|stop|unlink)\s*[.!]?\s*$/i;
/** WhatsApp allows 4,096 characters; longer than this is not a question but a cost. */
const MAX_TURN_CHARS = 1000;
/** Pairing answers and instructions per contact per minute. */
const NOTICE_LIMIT_PER_MINUTE = 3;
/** Meta repeats an undelivered webhook for up to 7 days. */
const DEDUPE_DAYS = 8;

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

const NOTICE = {
  linked:
    "WhatsApp ini sudah tersambung ke halaman demo Klinik Sehat Prima. Isi chat ini tampil di halaman yang menampilkan kode tadi, dan terhapus setelah sesi demo berakhir.\n\nSilakan tanya harga atau jadwal. Ketik PUTUS untuk memutus sambungan.",
  bad_code: "Kode demo tidak dikenal atau sudah kedaluwarsa. Buat kode baru di halaman demo, lalu kirim lagi ke sini.",
  not_linked: "Halo! Ini nomor uji untuk demo Klinik Sehat Prima (klinik fiktif). Untuk mencoba, buat kode di halaman demo lalu kirim kodenya ke sini.",
  unlinked: "Sambungan ke halaman demo sudah diputus. Terima kasih sudah mencoba.",
} as const;
/** Same notices for an example that speaks English only. The other two go to senders whose business is not known yet. */
const NOTICE_EN: Partial<Record<keyof typeof NOTICE, (b: Business) => string>> = {
  linked: (b) =>
    `This WhatsApp is now connected to the ${b.name} demo page. This chat appears on the page that showed the code, and is deleted when the demo session ends.\n\nAsk about a price or a free time. Send STOP to disconnect.`,
  unlinked: () => "Disconnected from the demo page. Thanks for trying it.",
};
const noticeText = (n: keyof typeof NOTICE, b?: Business) => (b && !b.langs.includes("id") ? NOTICE_EN[n]?.(b) : undefined) ?? NOTICE[n];

const TEXT_ONLY: Record<Lang, string> = {
  id: "Maaf kak, saya baru bisa membaca pesan teks. Boleh diketik saja? Kalau perlu dibantu orang, tulis \"minta admin\" ya.",
  en: "Sorry, I can only read text messages. Could you type it instead? If you need a person, write \"talk to a person\".",
};
const TOO_LONG: Record<Lang, string> = {
  id: "Pesannya cukup panjang kak, jadi saya teruskan ke admin supaya dibaca utuh ya.",
  en: "That's a long message, so I'm passing it to a person who will read all of it.",
};
const TROUBLE: Record<Lang, string> = {
  id: "Maaf kak, sistem kami sedang ada gangguan. Boleh kirim ulang pesannya sebentar lagi?",
  en: "Sorry, we're having a technical problem. Could you send your message again in a moment?",
};
/** Shown to the admin in place of media, which the demo does not download. */
const MEDIA_LABEL: Record<string, string> = {
  image: "[gambar]",
  audio: "[pesan suara]",
  video: "[video]",
  document: "[dokumen]",
  sticker: "[stiker]",
  location: "[lokasi]",
  contacts: "[kontak]",
  other: "[lampiran]",
};
const MEDIA_LABEL_EN: Record<string, string> = {
  image: "[photo]",
  audio: "[voice message]",
  video: "[video]",
  document: "[document]",
  sticker: "[sticker]",
  location: "[location]",
  contacts: "[contact]",
  other: "[attachment]",
};

// --- pairing -----------------------------------------------------------------------

export async function createLinkCode(guestSessionId: string): Promise<WhatsAppLink> {
  const code = `DEMO-${Array.from({ length: 8 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join("")}`;
  const [row] = await query<{ code_expires_at: Date }>(
    `INSERT INTO wa_links (guest_session_id, code_hash, code_expires_at) VALUES ($1, $2, now() + make_interval(mins => $3))
     ON CONFLICT (guest_session_id) DO UPDATE SET code_hash = EXCLUDED.code_hash, code_expires_at = EXCLUDED.code_expires_at
     RETURNING code_expires_at`,
    [guestSessionId, sha256(code), CODE_TTL_MINUTES],
  );
  await query(`DELETE FROM wa_inbound WHERE guest_session_id IS NULL AND received_at < now() - make_interval(days => $1)`, [DEDUPE_DAYS]);
  const number = env().WHATSAPP_DISPLAY_NUMBER;
  return { code, url: number ? `https://wa.me/${number}?text=${code}` : null, expiresAt: row!.code_expires_at.toISOString() };
}

export async function isLinked(guestSessionId: string): Promise<boolean> {
  return (await query(`SELECT 1 FROM wa_links WHERE guest_session_id = $1 AND linked_at IS NOT NULL`, [guestSessionId])).length > 0;
}

/** Forgets the contact. Anything still waiting is dropped, so it can never reach the next phone that pairs. */
async function clearLink(c: PoolClient, guestSessionId: string): Promise<void> {
  await c.query(`UPDATE wa_links SET wa_phone = NULL, wa_user_id = NULL, linked_at = NULL WHERE guest_session_id = $1`, [guestSessionId]);
  await c.query(`UPDATE wa_deliveries SET status = 'failed' WHERE guest_session_id = $1 AND status = 'queued'`, [guestSessionId]);
  await c.query(`UPDATE wa_inbound SET claimed_at = now() WHERE guest_session_id = $1 AND claimed_at IS NULL`, [guestSessionId]);
  await db.bumpRev(c, guestSessionId);
}

export const unlink = (guestSessionId: string) => withTransaction((c) => clearLink(c, guestSessionId));

/** Matches on the user id first; the phone counts only when it cannot belong to a different user id. */
async function findLink(c: PoolClient, contact: Contact): Promise<string | null> {
  const r = await c.query<{ guest_session_id: string }>(
    `SELECT l.guest_session_id FROM wa_links l JOIN wa_sessions s ON s.id = l.guest_session_id
      WHERE l.linked_at IS NOT NULL AND s.last_seen_at > now() - make_interval(hours => $3)
        AND (l.wa_user_id = $1 OR (l.wa_phone = $2 AND (l.wa_user_id IS NULL OR $1::text IS NULL)))`,
    [contact.userId, contact.phone, db.SESSION_TTL_HOURS],
  );
  return r.rows[0]?.guest_session_id ?? null;
}

async function redeemCode(c: PoolClient, code: string, contact: Contact): Promise<string | null> {
  // Clearing the hash in the same statement makes the code single-use, also under two parallel deliveries.
  const r = await c.query<{ guest_session_id: string }>(
    `UPDATE wa_links SET code_hash = NULL, code_expires_at = NULL WHERE code_hash = $1 AND code_expires_at > now() RETURNING guest_session_id`,
    [sha256(code.toUpperCase())],
  );
  const target = r.rows[0]?.guest_session_id;
  if (!target) return null;
  // One phone, one sandbox: drop this contact's previous pairing and this sandbox's previous phone.
  const old = await c.query<{ guest_session_id: string }>(`SELECT guest_session_id FROM wa_links WHERE wa_phone = $1 OR wa_user_id = $2`, [contact.phone, contact.userId]);
  for (const id of new Set([target, ...old.rows.map((x) => x.guest_session_id)])) await clearLink(c, id);
  await c.query(`UPDATE wa_links SET wa_phone = $2, wa_user_id = $3, linked_at = now() WHERE guest_session_id = $1`, [target, contact.phone, contact.userId]);
  return target;
}

// --- receiving ---------------------------------------------------------------------

export type Ingested =
  | { action: "turn"; guestSessionId: string; wamid: string }
  | { action: "notice"; notice: keyof typeof NOTICE; contact: Contact; guestSessionId?: string };

/**
 * The part that must finish before Meta gets its 200: store the message, once.
 * Returns null for a repeated delivery.
 */
export async function ingest(m: InboundMessage): Promise<Ingested | null> {
  return withTransaction(async (c): Promise<Ingested | null> => {
    const fresh = await c.query(`INSERT INTO wa_inbound (wamid) VALUES ($1) ON CONFLICT DO NOTHING`, [m.wamid]);
    if (fresh.rowCount !== 1) return null;
    const notice = (n: keyof typeof NOTICE, guestSessionId?: string): Ingested => ({ action: "notice", notice: n, contact: m.contact, guestSessionId });

    const code = m.kind === "text" ? m.text.match(CODE_PATTERN)?.[0] : undefined;
    if (code) {
      const target = await redeemCode(c, code, m.contact);
      return target ? notice("linked", target) : notice("bad_code");
    }

    const guestSessionId = await findLink(c, m.contact);
    if (!guestSessionId) return notice("not_linked");
    if (m.kind === "text" && UNLINK_PATTERN.test(m.text)) {
      await clearLink(c, guestSessionId);
      return notice("unlinked", guestSessionId);
    }
    await c.query(`UPDATE wa_inbound SET guest_session_id = $2, kind = $3, body = $4 WHERE wamid = $1`, [m.wamid, guestSessionId, m.kind, m.text]);
    return { action: "turn", guestSessionId, wamid: m.wamid };
  });
}

/** Everything slow, after the 200: answers, LLM turns, sending. Never throws. */
export async function processIngested(items: Ingested[], deps: AgentDeps = {}): Promise<void> {
  const turns = new Map<string, string>();
  for (const i of items) if (i.action === "turn") turns.set(i.guestSessionId, i.wamid);
  const jobs = [
    ...items.flatMap((i) => (i.action === "notice" ? [sendNotice(i.contact, i.notice, i.guestSessionId)] : [])),
    ...[...turns].map(([id, wamid]) => runInbound(id, wamid, deps)),
  ];
  for (const r of await Promise.allSettled(jobs)) {
    if (r.status === "rejected") console.error("[whatsapp] job failed:", r.reason instanceof Error ? r.reason.message : "unknown");
  }
}

async function sendNotice(contact: Contact, notice: keyof typeof NOTICE, guestSessionId?: string): Promise<void> {
  const key = sha256(contact.userId ?? contact.phone ?? "").slice(0, 24);
  if (!(await checkRateLimit(`wa-notice:${key}`, NOTICE_LIMIT_PER_MINUTE)).success) return;
  const business = guestSessionId ? await db.businessOf(guestSessionId) : undefined;
  await sendWhatsApp(contact, { text: noticeText(notice, business) });
}

async function runInbound(guestSessionId: string, wamid: string, deps: AgentDeps): Promise<void> {
  if (!aiLocked(await db.getStatus(guestSessionId))) void markReadAndTyping(wamid);
  const wait = env().WHATSAPP_DEBOUNCE_MS;
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));

  // Whoever claims first answers for all messages so far; a parallel worker then finds nothing left.
  const rows = await query<{ seq: string; kind: InboundMessage["kind"]; body: string }>(
    `UPDATE wa_inbound SET claimed_at = now() WHERE guest_session_id = $1 AND claimed_at IS NULL RETURNING seq, kind, body`,
    [guestSessionId],
  );
  if (rows.length === 0) return;
  rows.sort((a, b) => Number(a.seq) - Number(b.seq));
  const text = rows.filter((r) => r.kind === "text").map((r) => r.body).join("\n");
  const business = await db.businessOf(guestSessionId);
  const lang = speaks(business, guessLang([...(await db.openCustomerMessages(guestSessionId)), text].join(" ")));
  const labels = business.langs.includes("id") ? MEDIA_LABEL : MEDIA_LABEL_EN;
  const media = rows.filter((r) => r.kind === "unsupported").map((r) => labels[r.body] ?? labels.other);

  try {
    await db.refreshSession(guestSessionId);
    if (media.length > 0) await db.recordCustomerMessage(guestSessionId, media.join(" "));
    if (text === "") {
      await db.insertAiReply(guestSessionId, TEXT_ONLY[lang], []);
    } else if (text.length > MAX_TURN_CHARS) {
      await db.recordCustomerMessage(guestSessionId, text);
      await db.transitionConversation(guestSessionId, "request_handoff", lang === "id" ? "Pesan panjang, perlu dibaca admin" : "Long message, needs a person to read it");
      await db.insertAiReply(guestSessionId, TOO_LONG[lang], []);
    } else if (!(await checkRateLimit(`wa-in:${guestSessionId}`, env().WA_RATE_LIMIT_PER_MINUTE)).success) {
      // Still stored, so an admin sees it. No reply: answering a flood costs money per message.
      await db.recordCustomerMessage(guestSessionId, text);
    } else {
      await handleCustomerMessage(guestSessionId, text, lang, deps);
    }
  } catch (err) {
    console.error("[whatsapp] turn failed:", err instanceof Error ? err.message : "unknown");
    await db.insertAiReply(guestSessionId, TROUBLE[lang], []);
  }
  await deliverPending(guestSessionId);
}

const ID_WORDS = /\b(saya|aku|mau|berapa|kak|min|ada|besok|bisa|jam|yang|untuk|halo|harga|apa|kapan|tidak|nggak|gak|atas|nama|gigi|dokter|buka|tolong|makasih|terima|kasih|pagi|siang|sore)\b/gi;
const EN_WORDS = /\b(the|is|are|do|does|you|your|what|how|much|want|can|could|please|have|my|for|book|tomorrow|price|hello|thanks|open|when|would|like|need|with|morning|afternoon)\b/gi;

/** WhatsApp has no language switch, so count common words. Ties go to Indonesian. */
export function guessLang(text: string): Lang {
  return (text.match(EN_WORDS)?.length ?? 0) > (text.match(ID_WORDS)?.length ?? 0) ? "en" : "id";
}

// --- sending -----------------------------------------------------------------------

/** Sends every queued AI and admin message of one sandbox, oldest first. Each row is claimed once, so never sent twice. */
export async function deliverPending(guestSessionId: string): Promise<void> {
  const rows = await query<{ message_id: string; body: string; buttons: QuickReply[]; wa_phone: string | null; wa_user_id: string | null }>(
    `UPDATE wa_deliveries d SET status = 'sending'
       FROM wa_messages m, wa_links l
      WHERE d.guest_session_id = $1 AND d.status = 'queued'
        AND m.id = d.message_id AND l.guest_session_id = d.guest_session_id AND l.linked_at IS NOT NULL
      RETURNING d.message_id, m.body, m.buttons, l.wa_phone, l.wa_user_id`,
    [guestSessionId],
  );
  rows.sort((a, b) => Number(a.message_id) - Number(b.message_id));
  for (const r of rows) {
    const sent = await sendWhatsApp({ phone: r.wa_phone, userId: r.wa_user_id }, { text: r.body, buttons: r.buttons, ref: r.message_id });
    await withTransaction(async (c) => {
      // A status webhook can overtake this update; then only the message id is still missing.
      await c.query(
        `UPDATE wa_deliveries SET wamid = $2, status = CASE WHEN status = 'sending' THEN $3 ELSE status END, error_code = COALESCE(error_code, $4) WHERE message_id = $1`,
        [r.message_id, sent.ok ? sent.wamid : null, sent.ok ? "sent" : "failed", sent.ok ? null : sent.errorCode],
      );
      await db.bumpRev(c, guestSessionId);
    });
  }
}

/** Sent, delivered, read, failed. Meta may send them out of order, so a status only moves forward. */
export async function applyStatus(s: StatusUpdate): Promise<void> {
  await withTransaction(async (c) => {
    const r = await c.query<{ guest_session_id: string }>(
      `UPDATE wa_deliveries SET status = $2, error_code = $3
        WHERE (wamid = $1 OR (wamid IS NULL AND message_id = $4::bigint))
          AND array_position(ARRAY['queued','sending','sent','delivered','read','failed'], status)
            < array_position(ARRAY['queued','sending','sent','delivered','read','failed'], $2)
        RETURNING guest_session_id`,
      [s.wamid, s.status, s.errorCode, s.ref && /^\d{1,18}$/.test(s.ref) ? s.ref : null],
    );
    if (r.rows[0]) await db.bumpRev(c, r.rows[0].guest_session_id);
  });
}
