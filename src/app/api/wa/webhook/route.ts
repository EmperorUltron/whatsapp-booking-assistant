import type { NextRequest } from "next/server";
import { runAfter } from "@/lib/core/after";
import { env, features } from "@/lib/core/env";
import { errorResponse } from "@/lib/core/errors";
import { parseWebhook, safeEqual, verifySignature } from "@/lib/core/whatsapp-cloud";
import { applyStatus, ingest, processIngested, type Ingested } from "@/features/wa-cs/whatsapp";

/** Covers the debounce, two LLM attempts and sending, all after the 200. */
export const maxDuration = 120;

const plain = (body: string, status: number) => new Response(body, { status, headers: { "content-type": "text/plain", "cache-control": "no-store" } });

/** Meta calls this once, when the callback URL is saved in the app dashboard. */
export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams;
  if (!features().whatsapp) return plain("Not found", 404);
  const ok = q.get("hub.mode") === "subscribe" && safeEqual(q.get("hub.verify_token") ?? "", env().WHATSAPP_VERIFY_TOKEN!);
  return ok ? plain(q.get("hub.challenge") ?? "", 200) : plain("Forbidden", 403);
}

/**
 * Signature first, then store, then 200, then the slow work. A failure before
 * the 200 makes Meta deliver again, and the stored message id drops repeats.
 */
export async function POST(req: NextRequest) {
  if (!features().whatsapp) return plain("Not found", 404);
  const e = env();
  const raw = Buffer.from(await req.arrayBuffer());
  if (!verifySignature(raw, req.headers.get("x-hub-signature-256"), e.WHATSAPP_APP_SECRET!)) {
    console.warn("[whatsapp] webhook refused: signature does not match WHATSAPP_APP_SECRET");
    return plain("Invalid signature", 401);
  }
  try {
    let json: unknown;
    try {
      json = JSON.parse(raw.toString("utf8"));
    } catch {
      return plain("Bad request", 400);
    }
    const { messages, statuses } = parseWebhook(json, e.WHATSAPP_PHONE_NUMBER_ID!);
    // Counts only: never the text or the number.
    console.info(`[whatsapp] webhook accepted: ${messages.length} messages, ${statuses.length} statuses`);
    const ingested: Ingested[] = [];
    try {
      for (const m of messages) {
        const r = await ingest(m);
        if (r) ingested.push(r);
      }
      for (const s of statuses) await applyStatus(s);
    } finally {
      // Also when a later item failed: Meta's repeat skips the ones already stored.
      if (ingested.length > 0) runAfter(() => processIngested(ingested));
    }
    return plain("OK", 200);
  } catch (err) {
    return errorResponse(err);
  }
}
