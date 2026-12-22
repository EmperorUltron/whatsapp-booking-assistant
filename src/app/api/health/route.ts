import { connection, NextResponse } from "next/server";
import { features } from "@/lib/core/env";
import { ping } from "@/lib/core/db";


/** Readiness only: booleans, no versions, hosts or secrets. */
export async function GET() {
  await connection(); // always evaluate at request time
  const f = features();
  const db = f.database ? await ping() : false;
  const ready = db;
  return NextResponse.json(
    {
      status: ready ? "ok" : "degraded",
      checks: {
        database: db,
        llm: f.gemini || f.groq ? "configured" : "rules_only",
        rateLimit: f.upstash ? "upstash" : "memory",
        whatsapp: f.whatsapp,
        turnstile: f.turnstile,
        tracing: f.langfuse,
      },
    },
    { status: ready ? 200 : 503, headers: { "Cache-Control": "no-store" } },
  );
}
