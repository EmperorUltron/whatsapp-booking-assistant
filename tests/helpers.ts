import { NextRequest } from "next/server";
import { GET as bookingsGET } from "@/app/api/wa/bookings/route";
import { GET as messagesGET } from "@/app/api/wa/messages/route";
import { POST as handoffPOST } from "@/app/api/wa/admin/handoff/route";
import { POST as replyPOST } from "@/app/api/wa/admin/reply/route";
import { POST as resetPOST } from "@/app/api/wa/reset/route";
import { POST as sendPOST } from "@/app/api/wa/send/route";
import { POST as sessionPOST } from "@/app/api/wa/session/route";
import { SESSION_COOKIE } from "@/features/wa-cs/http";
import type { BookingsPayload, Snapshot } from "@/features/wa-cs/schema";

let ipCounter = 0;
export const freshIp = () => `10.${(++ipCounter >> 8) & 255}.${ipCounter & 255}.1`;

type Handler = (req: NextRequest) => Promise<Response>;

export async function call(handler: Handler, o: { method?: "GET" | "POST"; cookie?: string; body?: unknown; ip?: string; search?: string }) {
  const res = await handler(
    new NextRequest(`http://localhost/api/wa/x${o.search ?? ""}`, {
      method: o.method ?? "POST",
      headers: {
        "content-type": "application/json",
        "x-forwarded-for": o.ip ?? freshIp(),
        ...(o.cookie ? { cookie: `${SESSION_COOKIE}=${o.cookie}` } : {}),
      },
      ...(o.method === "GET" ? {} : { body: typeof o.body === "string" ? o.body : JSON.stringify(o.body ?? {}) }),
    }),
  );
  const text = await res.text();
  return { status: res.status, headers: res.headers, text, json: JSON.parse(text) as Record<string, never> & { error?: { code: string } } };
}

/** A visitor with a cookie, driving the real route handlers. */
export async function visitor(existingCookie?: string) {
  let cookie = existingCookie ?? "";
  const takeCookie = (h: Headers) => {
    const m = h.get("set-cookie")?.match(new RegExp(`${SESSION_COOKIE}=([^;]+)`));
    if (m) cookie = m[1]!;
  };
  if (!cookie) takeCookie((await call(sessionPOST, {})).headers);
  return {
    get cookie() {
      return cookie;
    },
    send: async (text: string, lang: "id" | "en" = "id") => {
      const r = await call(sendPOST, { cookie, body: { text, lang } });
      return { ...r, snapshot: (r.json as unknown as { snapshot: Snapshot }).snapshot };
    },
    snapshot: async () => (await call(messagesGET, { method: "GET", cookie })).json as unknown as Snapshot,
    bookings: async () => (await call(bookingsGET, { method: "GET", cookie })).json as unknown as BookingsPayload,
    handoff: (action: string) => call(handoffPOST, { cookie, body: { action } }),
    reply: (text: string) => call(replyPOST, { cookie, body: { text } }),
    reset: async () => {
      const r = await call(resetPOST, { cookie });
      takeCookie(r.headers);
      return r;
    },
  };
}

export const lastAi = (s: Snapshot) => s.messages.findLast((m) => m.role === "ai")!;
