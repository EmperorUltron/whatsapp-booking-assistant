import type { NextRequest } from "next/server";
import { features } from "@/lib/core/env";
import { errorResponse } from "@/lib/core/errors";
import { createSession, deleteSession, getBookings, getSnapshot, resolveSession } from "@/features/wa-cs/db-queries";
import { jsonNoStore, limitAction, readBody, SESSION_COOKIE, setSessionCookie } from "@/features/wa-cs/http";
import { emptyBodySchema } from "@/features/wa-cs/schema";

/** Deletes the caller's own sandbox (chat, bookings, slots, trace) and opens a new one under a new token. */
export async function POST(req: NextRequest) {
  try {
    await limitAction(req);
    await readBody(req, emptyBodySchema);
    const old = await resolveSession(req.cookies.get(SESSION_COOKIE)?.value);
    if (old) await deleteSession(old);
    const { guestSessionId, token } = await createSession();
    const [snapshot, bookings] = await Promise.all([getSnapshot(guestSessionId), getBookings(guestSessionId)]);
    const res = jsonNoStore({ snapshot, bookings, whatsapp: features().whatsapp });
    setSessionCookie(res, token);
    return res;
  } catch (err) {
    return errorResponse(err);
  }
}
