import type { NextRequest } from "next/server";
import { AppError, errorResponse } from "@/lib/core/errors";
import { getSnapshot, insertAdminReply } from "@/features/wa-cs/db-queries";
import { jsonNoStore, limitAction, readBody, requireSession } from "@/features/wa-cs/http";
import { adminReplySchema } from "@/features/wa-cs/schema";

/**
 * Demo: each visitor plays both customer and admin of their own sandbox, so the
 * guest session is the only credential. A client build puts staff login here.
 */
export async function POST(req: NextRequest) {
  try {
    await limitAction(req);
    const { text } = await readBody(req, adminReplySchema);
    const guestSessionId = await requireSession(req);
    if (!(await insertAdminReply(guestSessionId, text))) throw new AppError("conflict", "Take over the chat before replying.");
    return jsonNoStore({ snapshot: await getSnapshot(guestSessionId) });
  } catch (err) {
    return errorResponse(err);
  }
}
