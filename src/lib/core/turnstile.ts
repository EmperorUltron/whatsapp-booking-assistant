import { env } from "./env";
import { AppError } from "./errors";

const VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

export function turnstileEnabled(): boolean {
  const e = env();
  return Boolean(e.TURNSTILE_SECRET_KEY && e.NEXT_PUBLIC_TURNSTILE_SITE_KEY);
}

/** No-op when Turnstile is not configured; otherwise rejects missing or invalid tokens. */
export async function assertHuman(token: string | undefined, ip: string): Promise<void> {
  if (!turnstileEnabled()) return;
  if (!token) throw new AppError("bot_check_failed", "Bot check required.");
  const body = new URLSearchParams({ secret: env().TURNSTILE_SECRET_KEY!, response: token });
  if (ip !== "unknown") body.set("remoteip", ip);
  try {
    const res = await fetch(VERIFY_URL, { method: "POST", body, signal: AbortSignal.timeout(5000) });
    const data = (await res.json()) as { success?: boolean };
    if (!data.success) throw new AppError("bot_check_failed", "Bot check failed. Please retry.");
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError("bot_check_failed", "Bot check could not be verified. Please retry.");
  }
}
