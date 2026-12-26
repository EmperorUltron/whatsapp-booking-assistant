import { NextRequest } from "next/server";
import { GET as bookingsGET } from "@/app/api/wa/bookings/route";
import { GET as messagesGET } from "@/app/api/wa/messages/route";
import { POST as handoffPOST } from "@/app/api/wa/admin/handoff/route";
import { POST as replyPOST } from "@/app/api/wa/admin/reply/route";
import { POST as resetPOST } from "@/app/api/wa/reset/route";
import { POST as sendPOST } from "@/app/api/wa/send/route";
import { POST as sessionPOST } from "@/app/api/wa/session/route";
import { BUSINESSES, DEFAULT_BUSINESS, type BusinessId } from "@/features/wa-cs/businesses";
import * as db from "@/features/wa-cs/db-queries";
import { BUSINESS_HEADER, sessionCookie } from "@/features/wa-cs/http";
import type { BookingsPayload, Snapshot } from "@/features/wa-cs/schema";

let ipCounter = 0;
export const freshIp = () => `10.${(++ipCounter >> 8) & 255}.${ipCounter & 255}.1`;

type Handler = (req: NextRequest) => Promise<Response>;

export async function call(handler: Handler, o: { method?: "GET" | "POST"; cookie?: string; body?: unknown; ip?: string; search?: string; business?: BusinessId }) {
  const res = await handler(
    new NextRequest(`http://localhost/api/wa/x${o.search ?? ""}`, {
      method: o.method ?? "POST",
      headers: {
        "content-type": "application/json",
        "x-forwarded-for": o.ip ?? freshIp(),
        ...(o.business ? { [BUSINESS_HEADER]: o.business } : {}),
        ...(o.cookie ? { cookie: `${sessionCookie(o.business ?? DEFAULT_BUSINESS)}=${o.cookie}` } : {}),
      },
      ...(o.method === "GET" ? {} : { body: typeof o.body === "string" ? o.body : JSON.stringify(o.body ?? {}) }),
    }),
  );
  const text = await res.text();
  return { status: res.status, headers: res.headers, text, json: JSON.parse(text) as Record<string, never> & { error?: { code: string } } };
}

/** A visitor with a cookie, driving the real route handlers. */
export async function visitor(existingCookie?: string, business?: BusinessId) {
  let cookie = existingCookie ?? "";
  const takeCookie = (h: Headers) => {
    const m = h.get("set-cookie")?.match(new RegExp(`${sessionCookie(business ?? DEFAULT_BUSINESS)}=([^;]+)`));
    if (m) cookie = m[1]!;
  };
  if (!cookie) takeCookie((await call(sessionPOST, { business })).headers);
  return {
    get cookie() {
      return cookie;
    },
    send: async (text: string, lang: "id" | "en" = "id") => {
      const r = await call(sendPOST, { cookie, business, body: { text, lang } });
      return { ...r, snapshot: (r.json as unknown as { snapshot: Snapshot }).snapshot };
    },
    snapshot: async () => (await call(messagesGET, { method: "GET", cookie, business })).json as unknown as Snapshot,
    bookings: async () => (await call(bookingsGET, { method: "GET", cookie, business })).json as unknown as BookingsPayload,
    handoff: (action: string) => call(handoffPOST, { cookie, business, body: { action } }),
    reply: (text: string) => call(replyPOST, { cookie, business, body: { text } }),
    reset: async () => {
      const r = await call(resetPOST, { cookie, business });
      takeCookie(r.headers);
      return r;
    },
  };
}

export const lastAi = (s: Snapshot) => s.messages.findLast((m) => m.role === "ai")!;

/** A new sandbox. A plumber's customer has already said where they live and how to reach them. */
export async function customerOf(business: BusinessId) {
  const session = await db.createSession(business);
  if (BUSINESSES[business].visit) await db.updateLead(session.guestSessionId, { address: "12 Paperbark Lane, Newtown", phone: "0491 570 006" });
  return session;
}
