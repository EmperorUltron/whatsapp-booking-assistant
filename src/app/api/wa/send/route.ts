import type { NextRequest } from "next/server";
import { AppError, errorResponse } from "@/lib/core/errors";
import { scheduleTrace } from "@/lib/core/langfuse";
import { clientIp } from "@/lib/core/rate-limit";
import { assertHuman } from "@/lib/core/turnstile";
import { handleCustomerMessage } from "@/features/wa-cs/agent";
import { getSnapshot } from "@/features/wa-cs/db-queries";
import { jsonNoStore, limitChat, rateLimitHeaders, readBody, requireSession } from "@/features/wa-cs/http";
import { sendRequestSchema } from "@/features/wa-cs/schema";
import { isLinked } from "@/features/wa-cs/whatsapp";

export const maxDuration = 60;

/** Customer message in, full conversation snapshot out. The takeover lock lives in handleCustomerMessage. */
export async function POST(req: NextRequest) {
  try {
    const rl = await limitChat(req);
    const body = await readBody(req, sendRequestSchema);
    const guestSessionId = await requireSession(req);
    // Otherwise the phone would get answers to questions it never asked.
    if (await isLinked(guestSessionId)) throw new AppError("conflict", "This chat is connected to WhatsApp. Send from the phone.");
    await assertHuman(body.turnstileToken, clientIp(req.headers));

    const startedAt = new Date();
    const turn = await handleCustomerMessage(guestSessionId, body.text, body.lang);
    // Metadata only: message text stays in our own database.
    scheduleTrace(() => ({
      name: "wa-cs-turn",
      input: { lang: body.lang, chars: body.text.length },
      output: { mode: turn.mode, guard: turn.guard },
      metadata: { provider: turn.provider, latencyMs: turn.latencyMs },
      startedAt,
      endedAt: new Date(),
      model: turn.model,
      usage: { input: turn.tokensIn ?? 0, output: turn.tokensOut ?? 0 },
    }));

    return jsonNoStore(
      { snapshot: await getSnapshot(guestSessionId), rateLimit: { limit: rl.limit, remaining: rl.remaining, backend: rl.backend } },
      rateLimitHeaders(rl),
    );
  } catch (err) {
    return errorResponse(err);
  }
}
