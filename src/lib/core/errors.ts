import { NextResponse } from "next/server";

export type ErrorCode =
  | "bad_request"
  | "not_found"
  | "session_required"
  | "conflict"
  | "rate_limited"
  | "bot_check_failed"
  | "db_unavailable"
  | "index_mismatch"
  | "internal";

const STATUS: Record<ErrorCode, number> = {
  bad_request: 400,
  not_found: 404,
  session_required: 401,
  conflict: 409,
  rate_limited: 429,
  bot_check_failed: 403,
  db_unavailable: 503,
  index_mismatch: 503,
  internal: 500,
};

/** An error whose message is safe to show to the client. */
export class AppError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly headers?: Record<string, string>;

  constructor(code: ErrorCode, message: string, headers?: Record<string, string>) {
    super(message);
    this.name = "AppError";
    this.code = code;
    this.status = STATUS[code];
    this.headers = headers;
  }
}

/** Converts any thrown value into a JSON response without leaking internals. */
export function errorResponse(err: unknown): NextResponse {
  if (err instanceof AppError) {
    return NextResponse.json(
      { error: { code: err.code, message: err.message } },
      { status: err.status, headers: err.headers },
    );
  }
  console.error("[unhandled]", err instanceof Error ? err.message : err);
  return NextResponse.json(
    { error: { code: "internal", message: "Something went wrong. Please try again." } },
    { status: 500 },
  );
}
