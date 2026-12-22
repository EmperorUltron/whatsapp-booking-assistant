import { unstable_rethrow } from "next/navigation";
import type { NextRequest } from "next/server";
import { errorResponse } from "@/lib/core/errors";
import { getBookings } from "@/features/wa-cs/db-queries";
import { jsonNoStore, requireSession } from "@/features/wa-cs/http";

export async function GET(req: NextRequest) {
  try {
    return jsonNoStore(await getBookings(await requireSession(req)));
  } catch (err) {
    unstable_rethrow(err); // lets Next.js mark the route as dynamic at build time
    return errorResponse(err);
  }
}
