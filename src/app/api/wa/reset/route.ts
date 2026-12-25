import type { NextRequest } from "next/server";
import { features } from "@/lib/core/env";
import { errorResponse } from "@/lib/core/errors";
import { createSession, deleteSession, getBookings, getSnapshot } from "@/features/wa-cs/db-queries";
import { currentSession, jsonNoStore, limitAction, readBody, requestBusiness, setSessionCookie } from "@/features/wa-cs/http";
import { emptyBodySchema } from "@/features/wa-cs/schema";

/** Deletes the caller's own sandbox (chat, bookings, slots, trace) and opens a new one under a new token. */
export async function POST(req: NextRequest) {
  try {
    await limitAction(req);
    await readBody(req, emptyBodySchema);
    const businessId = requestBusiness(req);
    const old = await currentSession(req);
    if (old) await deleteSession(old);
    const { guestSessionId, token } = await createSession(businessId);
    const [snapshot, bookings] = await Promise.all([getSnapshot(guestSessionId), getBookings(guestSessionId)]);
    const res = jsonNoStore({ snapshot, bookings, whatsapp: features().whatsapp });
    setSessionCookie(res, businessId, token);
    return res;
  } catch (err) {
    return errorResponse(err);
  }
}
