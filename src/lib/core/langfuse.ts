import { after } from "next/server";
import { env } from "./env";

export interface TraceInput {
  name: string;
  input: unknown;
  output: unknown;
  metadata?: Record<string, unknown>;
  startedAt: Date;
  endedAt: Date;
  model?: string;
  usage?: { input: number; output: number };
}

/**
 * Sends one trace + generation to Langfuse's public ingestion API.
 * Safe no-op when keys are unset; never throws and never blocks the response
 * for more than the short timeout.
 */
export async function traceGeneration(t: TraceInput): Promise<void> {
  const e = env();
  if (!e.LANGFUSE_PUBLIC_KEY || !e.LANGFUSE_SECRET_KEY) return;
  const traceId = crypto.randomUUID();
  const now = new Date().toISOString();
  const batch = [
    {
      id: crypto.randomUUID(),
      type: "trace-create",
      timestamp: now,
      body: { id: traceId, name: t.name, input: t.input, output: t.output, metadata: t.metadata, timestamp: t.startedAt.toISOString() },
    },
    {
      id: crypto.randomUUID(),
      type: "generation-create",
      timestamp: now,
      body: {
        id: crypto.randomUUID(),
        traceId,
        name: `${t.name}.generation`,
        model: t.model,
        startTime: t.startedAt.toISOString(),
        endTime: t.endedAt.toISOString(),
        usageDetails: t.usage ? { input: t.usage.input, output: t.usage.output } : undefined,
      },
    },
  ];
  try {
    const auth = Buffer.from(`${e.LANGFUSE_PUBLIC_KEY}:${e.LANGFUSE_SECRET_KEY}`).toString("base64");
    await fetch(`${e.LANGFUSE_BASE_URL.replace(/\/$/, "")}/api/public/ingestion`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Basic ${auth}` },
      body: JSON.stringify({ batch }),
      signal: AbortSignal.timeout(3000),
    });
  } catch (err) {
    console.warn("[langfuse] trace not sent:", err instanceof Error ? err.message : err);
  }
}

/**
 * Runs the trace after the response is sent (Next.js `after`), or in the
 * background when called outside a request scope (scripts, tests).
 */
export function scheduleTrace(t: TraceInput | (() => TraceInput)): void {
  const e = env();
  if (!e.LANGFUSE_PUBLIC_KEY || !e.LANGFUSE_SECRET_KEY) return;
  const run = () => traceGeneration(typeof t === "function" ? t() : t);
  try {
    after(run);
  } catch {
    void run();
  }
}
