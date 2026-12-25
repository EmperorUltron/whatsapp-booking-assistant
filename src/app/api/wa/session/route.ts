import type { NextRequest } from "next/server";
import { features } from "@/lib/core/env";
import { errorResponse } from "@/lib/core/errors";
import { createSession, getBookings, getSnapshot, listServices, refreshSession } from "@/features/wa-cs/db-queries";
import { currentSession, jsonNoStore, limitAction, readBody, requestBusiness, setSessionCookie } from "@/features/wa-cs/http";
import { emptyBodySchema } from "@/features/wa-cs/schema";

/** Opens the visitor's private sandbox, or resumes it when the cookie is still valid. */
export async function POST(req: NextRequest) {
  try {
    await limitAction(req);
    await readBody(req, emptyBodySchema);
    const businessId = requestBusiness(req);
    await listServices(businessId); // clear 503 when the seed has not run
    let guestSessionId = await currentSession(req);
    let newToken: string | undefined;
    if (guestSessionId) {
      await refreshSession(guestSessionId);
    } else {
      const created = await createSession(businessId);
      guestSessionId = created.guestSessionId;
      newToken = created.token;
    }
    const [snapshot, bookings] = await Promise.all([getSnapshot(guestSessionId), getBookings(guestSessionId)]);
    const res = jsonNoStore({ snapshot, bookings, whatsapp: features().whatsapp });
    if (newToken) setSessionCookie(res, businessId, newToken);
    return res;
  } catch (err) {
    return errorResponse(err);
  }
}
