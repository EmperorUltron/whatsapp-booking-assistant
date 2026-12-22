import type { NextRequest } from "next/server";
import { AppError, errorResponse } from "@/lib/core/errors";
import { getSnapshot, transitionConversation } from "@/features/wa-cs/db-queries";
import { jsonNoStore, limitAction, readBody, requireSession } from "@/features/wa-cs/http";
import { handoffSchema } from "@/features/wa-cs/schema";

export async function POST(req: NextRequest) {
  try {
    await limitAction(req);
    const { action } = await readBody(req, handoffSchema);
    const guestSessionId = await requireSession(req);
    if ((await transitionConversation(guestSessionId, action)) === null) {
      throw new AppError("conflict", "The conversation status has already changed.");
    }
    return jsonNoStore({ snapshot: await getSnapshot(guestSessionId) });
  } catch (err) {
    return errorResponse(err);
  }
}
