import { unstable_rethrow } from "next/navigation";
import type { NextRequest } from "next/server";
import { AppError, errorResponse } from "@/lib/core/errors";
import { getSnapshot } from "@/features/wa-cs/db-queries";
import { jsonNoStore, requireSession } from "@/features/wa-cs/http";

/** Polling endpoint. With an up-to-date ?rev= it costs two indexed reads and returns a few bytes. */
export async function GET(req: NextRequest) {
  try {
    const guestSessionId = await requireSession(req);
    const raw = req.nextUrl.searchParams.get("rev");
    if (raw !== null && !/^\d{1,15}$/.test(raw)) throw new AppError("bad_request", "Invalid request: rev.");
    return jsonNoStore(await getSnapshot(guestSessionId, raw === null ? undefined : Number(raw)));
  } catch (err) {
    unstable_rethrow(err); // lets Next.js mark the route as dynamic at build time
    return errorResponse(err);
  }
}
