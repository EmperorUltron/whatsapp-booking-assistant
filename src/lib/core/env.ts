import { z } from "zod";

/**
 * Server-side environment, validated once with zod.
 * Every integration is optional: missing keys switch that integration off
 * (or to its local fallback) instead of crashing the app.
 */
const emptyToUndefined = (v: unknown) =>
  typeof v === "string" && v.trim() === "" ? undefined : v;

const optionalString = z.preprocess(emptyToUndefined, z.string().min(1).optional());

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  DATABASE_URL: optionalString,

  GOOGLE_GENERATIVE_AI_API_KEY: optionalString,
  GEMINI_MODEL: z.preprocess(emptyToUndefined, z.string().default("gemini-3.5-flash-lite")),
  /** Tool-calling fallback while no Groq key is set. */
  GEMINI_FALLBACK_MODEL: z.preprocess(emptyToUndefined, z.string().default("gemini-3.1-flash-lite")),
  /** Gemini 3.x reasoning depth; "minimal" keeps latency low for grounded extraction. */
  GEMINI_THINKING_LEVEL: z.preprocess(emptyToUndefined, z.enum(["minimal", "low", "medium", "high"]).default("minimal")),
  GEMINI_EMBEDDING_MODEL: z.preprocess(emptyToUndefined, z.string().default("gemini-embedding-001")),
  EMBEDDING_DIM: z.preprocess(emptyToUndefined, z.coerce.number().int().min(128).max(2000).default(768)),

  GROQ_API_KEY: optionalString,
  GROQ_MODEL: z.preprocess(emptyToUndefined, z.string().default("openai/gpt-oss-20b")),

  LLM_TIMEOUT_MS: z.preprocess(emptyToUndefined, z.coerce.number().int().min(1000).max(60000).default(12000)),
  MAX_OUTPUT_TOKENS: z.preprocess(emptyToUndefined, z.coerce.number().int().min(64).max(4096).default(700)),
  /** Minimum cosine similarity for a chunk to count as evidence. Defaults per embedder. */
  RAG_MIN_SIMILARITY: z.preprocess(emptyToUndefined, z.coerce.number().min(0).max(1).optional()),
  RAG_TOP_K: z.preprocess(emptyToUndefined, z.coerce.number().int().min(1).max(10).default(5)),

  /** WhatsApp CS agent. "low" because "minimal" can stop multi-step tool use too early (Google's own guidance). */
  WA_GEMINI_THINKING_LEVEL: z.preprocess(emptyToUndefined, z.enum(["minimal", "low", "medium", "high"]).default("low")),
  WA_RATE_LIMIT_PER_MINUTE: z.preprocess(emptyToUndefined, z.coerce.number().int().min(1).max(1000).default(12)),

  /** WhatsApp Cloud API. The webhook answers 404 until all four of these are set. */
  WHATSAPP_ACCESS_TOKEN: optionalString,
  WHATSAPP_APP_SECRET: optionalString,
  WHATSAPP_VERIFY_TOKEN: optionalString,
  WHATSAPP_PHONE_NUMBER_ID: z.preprocess(emptyToUndefined, z.string().regex(/^\d+$/).optional()),
  /** The number customers write to, digits only with country code. Used for the wa.me link. */
  WHATSAPP_DISPLAY_NUMBER: z.preprocess(emptyToUndefined, z.string().regex(/^\d{6,15}$/).optional()),
  WHATSAPP_GRAPH_VERSION: z.preprocess(emptyToUndefined, z.string().regex(/^v\d+\.\d+$/).default("v26.0")),
  /** People send several short messages in a row: wait this long, then answer them as one. */
  WHATSAPP_DEBOUNCE_MS: z.preprocess(emptyToUndefined, z.coerce.number().int().min(0).max(10_000).default(2500)),

  UPSTASH_REDIS_REST_URL: optionalString,
  UPSTASH_REDIS_REST_TOKEN: optionalString,
  RATE_LIMIT_PER_MINUTE: z.preprocess(emptyToUndefined, z.coerce.number().int().min(1).max(1000).default(10)),

  TURNSTILE_SECRET_KEY: optionalString,
  NEXT_PUBLIC_TURNSTILE_SITE_KEY: optionalString,

  LANGFUSE_PUBLIC_KEY: optionalString,
  LANGFUSE_SECRET_KEY: optionalString,
  LANGFUSE_BASE_URL: z.preprocess(emptyToUndefined, z.string().url().default("https://cloud.langfuse.com")),
});

export type Env = z.infer<typeof schema>;

let cached: Env | undefined;

export function env(): Env {
  if (!cached) {
    const parsed = schema.safeParse(process.env);
    if (!parsed.success) {
      const fields = parsed.error.issues.map((i) => i.path.join(".")).join(", ");
      throw new Error(`Invalid environment variables: ${fields}`);
    }
    cached = parsed.data;
  }
  return cached;
}

/** Test helper: re-read process.env on next access. */
export function resetEnvCache(): void {
  cached = undefined;
}

export function features() {
  const e = env();
  return {
    database: Boolean(e.DATABASE_URL),
    gemini: Boolean(e.GOOGLE_GENERATIVE_AI_API_KEY),
    groq: Boolean(e.GROQ_API_KEY),
    whatsapp: Boolean(e.WHATSAPP_ACCESS_TOKEN && e.WHATSAPP_APP_SECRET && e.WHATSAPP_VERIFY_TOKEN && e.WHATSAPP_PHONE_NUMBER_ID),
    upstash: Boolean(e.UPSTASH_REDIS_REST_URL && e.UPSTASH_REDIS_REST_TOKEN),
    turnstile: Boolean(e.TURNSTILE_SECRET_KEY && e.NEXT_PUBLIC_TURNSTILE_SITE_KEY),
    langfuse: Boolean(e.LANGFUSE_PUBLIC_KEY && e.LANGFUSE_SECRET_KEY),
  };
}
