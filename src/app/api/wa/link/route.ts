import type { NextRequest } from "next/server";
import { features } from "@/lib/core/env";
import { AppError, errorResponse } from "@/lib/core/errors";
import { getSnapshot } from "@/features/wa-cs/db-queries";
import { jsonNoStore, limitAction, readBody, requireSession } from "@/features/wa-cs/http";
import { linkActionSchema } from "@/features/wa-cs/schema";
import { createLinkCode, unlink } from "@/features/wa-cs/whatsapp";

/** Pairs this sandbox with a phone (returns a one-time code to send from it), or ends the pairing. */
export async function POST(req: NextRequest) {
  try {
    if (!features().whatsapp) throw new AppError("not_found", "WhatsApp is not configured.");
    await limitAction(req);
    const { action } = await readBody(req, linkActionSchema);
    const guestSessionId = await requireSession(req);
    if (action === "create") return jsonNoStore({ link: await createLinkCode(guestSessionId) });
    await unlink(guestSessionId);
    return jsonNoStore({ snapshot: await getSnapshot(guestSessionId) });
  } catch (err) {
    return errorResponse(err);
  }
}
