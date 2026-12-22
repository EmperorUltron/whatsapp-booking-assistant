import { NextResponse, type NextRequest } from "next/server";
import type { z } from "zod";
import { env } from "@/lib/core/env";
import { AppError } from "@/lib/core/errors";
import { checkRateLimit, clientIp, type RateLimitResult } from "@/lib/core/rate-limit";
import { resolveSession } from "./db-queries";

export const SESSION_COOKIE = "wa_sid";
const MAX_BODY_BYTES = 8 * 1024;
/** Admin clicks and session creation are cheap but not free: a looser bucket than chat. */
const ACTION_LIMIT_PER_MINUTE = 30;

export const rateLimitHeaders = (r: RateLimitResult) => ({
  "X-RateLimit-Limit": String(r.limit),
  "X-RateLimit-Remaining": String(r.remaining),
});

async function enforce(bucket: string, req: NextRequest, limit: number): Promise<RateLimitResult> {
  const r = await checkRateLimit(`${bucket}:${clientIp(req.headers)}`, limit);
  if (!r.success) {
    const retryAfter = Math.max(1, Math.ceil((r.reset - Date.now()) / 1000));
    throw new AppError("rate_limited", "Too many requests. Please wait a minute.", { ...rateLimitHeaders(r), "Retry-After": String(retryAfter) });
  }
  return r;
}

/** Customer messages: the only bucket that can cost LLM calls. */
export const limitChat = (req: NextRequest) => enforce("wa-send", req, env().WA_RATE_LIMIT_PER_MINUTE);
export const limitAction = (req: NextRequest) => enforce("wa-action", req, ACTION_LIMIT_PER_MINUTE);

export async function readBody<T>(req: NextRequest, schema: z.ZodType<T>): Promise<T> {
  // JSON only: a cross-site HTML form cannot send this content type without a CORS preflight.
  if (!req.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
    throw new AppError("bad_request", "Content-Type must be application/json.");
  }
  const raw = await req.text();
  if (Buffer.byteLength(raw, "utf8") > MAX_BODY_BYTES) throw new AppError("bad_request", "Request body too large.");
  let json: unknown;
  try {
    json = raw === "" ? {} : JSON.parse(raw);
  } catch {
    throw new AppError("bad_request", "Body must be JSON.");
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) {
    const fields = [...new Set(parsed.error.issues.map((i) => i.path.join(".") || "body"))].join(", ");
    throw new AppError("bad_request", `Invalid request: ${fields}.`);
  }
  return parsed.data;
}

/** The only source of guestSessionId in the API layer. */
export async function requireSession(req: NextRequest): Promise<string> {
  const id = await resolveSession(req.cookies.get(SESSION_COOKIE)?.value);
  if (!id) throw new AppError("session_required", "Session expired. Please reload the page.");
  return id;
}

export function setSessionCookie(res: NextResponse, token: string): void {
  res.cookies.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: env().NODE_ENV === "production",
    path: "/",
    maxAge: 60 * 60 * 24,
  });
}

export const jsonNoStore = (body: unknown, headers: Record<string, string> = {}) =>
  NextResponse.json(body, { headers: { ...headers, "Cache-Control": "no-store" } });
