import { Ratelimit } from "@upstash/ratelimit";
import { Redis } from "@upstash/redis";
import { env } from "./env";

export interface RateLimitResult {
  success: boolean;
  limit: number;
  remaining: number;
  /** Unix ms when the window resets. */
  reset: number;
  backend: "upstash" | "memory";
}

const WINDOW_MS = 60_000;

/**
 * Per-instance sliding log used when Upstash is not configured (local dev,
 * tests). On serverless it is per-instance only, which is why production
 * should set the Upstash keys.
 */
class MemoryLimiter {
  private readonly hits = new Map<string, number[]>();
  constructor(private readonly limit: number) {}

  check(key: string, limit = this.limit, now = Date.now()): RateLimitResult {
    const recent = (this.hits.get(key) ?? []).filter((t) => now - t < WINDOW_MS);
    const success = recent.length < limit;
    if (success) recent.push(now);
    this.hits.set(key, recent);
    if (this.hits.size > 10_000) this.hits.delete(this.hits.keys().next().value as string);
    return {
      success,
      limit,
      remaining: Math.max(0, limit - recent.length),
      reset: (recent[0] ?? now) + WINDOW_MS,
      backend: "memory",
    };
  }

  reset(): void {
    this.hits.clear();
  }
}

const globalForRl = globalThis as unknown as { __ragMemLimiter?: MemoryLimiter; __ragUpstash?: Map<number, Ratelimit> };

/** `limitPerMinute` overrides RATE_LIMIT_PER_MINUTE for one bucket family (e.g. admin actions). */
export async function checkRateLimit(identifier: string, limitPerMinute?: number): Promise<RateLimitResult> {
  const e = env();
  const limit = limitPerMinute ?? e.RATE_LIMIT_PER_MINUTE;
  if (e.UPSTASH_REDIS_REST_URL && e.UPSTASH_REDIS_REST_TOKEN) {
    globalForRl.__ragUpstash ??= new Map();
    let limiter = globalForRl.__ragUpstash.get(limit);
    if (!limiter) {
      limiter = new Ratelimit({
        redis: new Redis({ url: e.UPSTASH_REDIS_REST_URL, token: e.UPSTASH_REDIS_REST_TOKEN }),
        limiter: Ratelimit.slidingWindow(limit, "60 s"),
        prefix: "grounded-rag",
        analytics: false,
      });
      globalForRl.__ragUpstash.set(limit, limiter);
    }
    try {
      const r = await limiter.limit(identifier);
      return { success: r.success, limit: r.limit, remaining: r.remaining, reset: r.reset, backend: "upstash" };
    } catch (err) {
      console.warn("[rate-limit] Upstash unreachable, using in-memory limiter:", err instanceof Error ? err.message : err);
    }
  }
  globalForRl.__ragMemLimiter ??= new MemoryLimiter(limit);
  return globalForRl.__ragMemLimiter.check(identifier, limit);
}

/** Test helper. */
export function resetMemoryRateLimiter(): void {
  globalForRl.__ragMemLimiter?.reset();
  globalForRl.__ragMemLimiter = undefined;
}

/** Best-effort client IP behind Vercel's proxy. */
export function clientIp(headers: Headers): string {
  const fwd = headers.get("x-forwarded-for");
  if (fwd) return fwd.split(",")[0]!.trim();
  return headers.get("x-real-ip") ?? "unknown";
}
