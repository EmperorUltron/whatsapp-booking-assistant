import { APICallError, generateText, isStepCount, Output, RetryError, type LanguageModel, type ModelMessage, type ToolSet } from "ai";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createGroq } from "@ai-sdk/groq";
import { createMistral } from "@ai-sdk/mistral";
import type { z } from "zod";
import { env } from "./env";

export type ProviderName = "gemini" | "groq" | "mistral";

export interface StructuredRequest<T> {
  system: string;
  prompt: string;
  schema: z.ZodType<T>;
}

export interface StructuredResult<T> {
  output: T;
  provider: ProviderName;
  model: string;
  usage: { inputTokens: number; outputTokens: number };
  /** Set when Gemini failed and Groq answered instead. */
  fallbackReason?: string;
}

/** Any function with this shape can stand in for the router (tests inject one). */
export type StructuredGenerator = <T>(req: StructuredRequest<T>) => Promise<StructuredResult<T>>;

export class NoLlmConfiguredError extends Error {
  constructor() {
    super("No LLM provider is configured");
    this.name = "NoLlmConfiguredError";
  }
}

export class LlmUnavailableError extends Error {
  readonly reasons: string[];
  constructor(reasons: string[]) {
    super(`All LLM providers failed: ${reasons.join("; ")}`);
    this.name = "LlmUnavailableError";
    this.reasons = reasons;
  }
}

/** Short, non-sensitive reason used for the fallback badge and traces. */
export function failureReason(err: unknown): string {
  const inner = RetryError.isInstance(err) ? err.lastError : err;
  if (APICallError.isInstance(inner)) {
    if (inner.statusCode === 429) return "rate_limited_429";
    if (inner.statusCode && inner.statusCode >= 500) return `upstream_${inner.statusCode}`;
    return `api_error_${inner.statusCode ?? "unknown"}`;
  }
  if (inner instanceof Error && (inner.name === "TimeoutError" || inner.name === "AbortError")) return "timeout";
  if (inner instanceof Error && inner.name.includes("NoObjectGenerated")) return "invalid_json";
  return "error";
}

/**
 * Gemini first; on any failure (429, timeout, 5xx, 404, unusable JSON), Groq.
 * Throws NoLlmConfiguredError / LlmUnavailableError so the caller can
 * degrade to the deterministic extractive answerer.
 */
export const generateStructured: StructuredGenerator = async <T,>(req: StructuredRequest<T>) => {
  const e = env();
  const attempts: { provider: ProviderName; model: string; run: () => ReturnType<typeof generateText> }[] = [];
  const common = {
    system: req.system,
    prompt: req.prompt,
    output: Output.object({ schema: req.schema }),
    maxOutputTokens: e.MAX_OUTPUT_TOKENS,
    temperature: 0,
  };

  if (e.GOOGLE_GENERATIVE_AI_API_KEY) {
    const google = createGoogleGenerativeAI({ apiKey: e.GOOGLE_GENERATIVE_AI_API_KEY });
    attempts.push({
      provider: "gemini",
      model: e.GEMINI_MODEL,
      run: () =>
        generateText({
          ...common,
          model: google(e.GEMINI_MODEL),
          maxRetries: 0,
          abortSignal: AbortSignal.timeout(e.LLM_TIMEOUT_MS),
          providerOptions: /^gemini-[3-9]/.test(e.GEMINI_MODEL)
            ? { google: { thinkingConfig: { thinkingLevel: e.GEMINI_THINKING_LEVEL } } }
            : undefined,
        }),
    });
  }
  if (e.GROQ_API_KEY) {
    const groq = createGroq({ apiKey: e.GROQ_API_KEY });
    attempts.push({
      provider: "groq",
      model: e.GROQ_MODEL,
      run: () => generateText({ ...common, model: groq(e.GROQ_MODEL), maxRetries: 1, abortSignal: AbortSignal.timeout(e.LLM_TIMEOUT_MS) }),
    });
  }
  if (attempts.length === 0) throw new NoLlmConfiguredError();

  const reasons: string[] = [];
  for (const attempt of attempts) {
    try {
      const result = await attempt.run();
      return {
        output: result.output as T,
        provider: attempt.provider,
        model: attempt.model,
        usage: {
          inputTokens: result.usage.inputTokens ?? 0,
          outputTokens: result.usage.outputTokens ?? 0,
        },
        fallbackReason: reasons.length ? `${reasons[0]}` : undefined,
      };
    } catch (err) {
      // Any primary failure (429, timeout, 5xx, retired model 404, bad JSON) tries the next provider.
      reasons.push(`${attempt.provider}:${failureReason(err)}`);
    }
  }
  throw new LlmUnavailableError(reasons);
};

// ---------------------------------------------------------------------------
// Tool calling (added for the WhatsApp CS portfolio; generateStructured above is unchanged)
// ---------------------------------------------------------------------------

export interface ToolLoopRequest {
  system: string;
  messages: ModelMessage[];
  tools: ToolSet;
  /** Hard cap on tool-calling rounds. After it, one final text-only step runs. */
  maxToolRounds: number;
  /** Gemini 3.x only. */
  thinkingLevel?: "minimal" | "low" | "medium" | "high";
}

export interface ToolLoopResult {
  text: string;
  provider: ProviderName;
  model: string;
  steps: number;
  usage: { inputTokens: number; outputTokens: number };
  fallbackReason?: string;
}

export type ToolLoopGenerator = (req: ToolLoopRequest) => Promise<ToolLoopResult>;

export interface ToolLoopAttempt {
  provider: ProviderName;
  modelId: string;
  model: LanguageModel;
  maxRetries?: number;
}

/**
 * Gemini, then one fallback: Groq when its key is set, otherwise Mistral.
 * Two attempts at most, so a turn with two timeouts still ends within the route's 60 s limit.
 */
export function configuredToolModels(): ToolLoopAttempt[] {
  const e = env();
  const attempts: ToolLoopAttempt[] = [];
  if (e.GOOGLE_GENERATIVE_AI_API_KEY) {
    const google = createGoogleGenerativeAI({ apiKey: e.GOOGLE_GENERATIVE_AI_API_KEY });
    attempts.push({
      provider: "gemini",
      modelId: e.GEMINI_MODEL,
      model: google(e.GEMINI_MODEL),
      // With no second provider, one retry per step rides out Gemini's short 503s. Finished tool calls are not repeated.
      maxRetries: e.GROQ_API_KEY || e.MISTRAL_API_KEY ? 0 : 1,
    });
  }
  if (e.GROQ_API_KEY) {
    const groq = createGroq({ apiKey: e.GROQ_API_KEY });
    attempts.push({ provider: "groq", modelId: e.GROQ_MODEL, model: groq(e.GROQ_MODEL), maxRetries: 1 });
  } else if (e.MISTRAL_API_KEY) {
    const mistral = createMistral({ apiKey: e.MISTRAL_API_KEY });
    attempts.push({ provider: "mistral", modelId: e.MISTRAL_MODEL, model: mistral(e.MISTRAL_MODEL), maxRetries: 1 });
  }
  return attempts;
}

/**
 * Bounded tool-calling loop with the Gemini → Groq or Mistral fallback.
 * A fallback restarts the turn, so every write tool passed in must be idempotent.
 * `attempts` exists for tests (AI SDK mock models).
 */
export async function runToolLoop(req: ToolLoopRequest, attempts: ToolLoopAttempt[] = configuredToolModels()): Promise<ToolLoopResult> {
  if (attempts.length === 0) throw new NoLlmConfiguredError();
  const e = env();
  const reasons: string[] = [];
  for (const attempt of attempts) {
    try {
      const result = await generateText({
        model: attempt.model,
        instructions: req.system,
        messages: req.messages,
        tools: req.tools,
        stopWhen: isStepCount(req.maxToolRounds + 1),
        prepareStep: ({ stepNumber }) => (stepNumber >= req.maxToolRounds ? { toolChoice: "none" as const } : undefined),
        maxOutputTokens: e.MAX_OUTPUT_TOKENS,
        temperature: 0,
        maxRetries: attempt.maxRetries ?? 0,
        timeout: { stepMs: e.LLM_TIMEOUT_MS, totalMs: Math.round(e.LLM_TIMEOUT_MS * 1.8) },
        providerOptions:
          attempt.provider === "gemini" && req.thinkingLevel && /^gemini-[3-9]/.test(attempt.modelId)
            ? { google: { thinkingConfig: { thinkingLevel: req.thinkingLevel } } }
            : undefined,
      });
      const text = result.text.trim();
      if (!text) throw new Error("Empty model reply");
      return {
        text,
        provider: attempt.provider,
        model: attempt.modelId,
        steps: result.steps.length,
        usage: { inputTokens: result.usage.inputTokens ?? 0, outputTokens: result.usage.outputTokens ?? 0 },
        fallbackReason: reasons[0],
      };
    } catch (err) {
      reasons.push(`${attempt.provider}:${failureReason(err)}`);
    }
  }
  throw new LlmUnavailableError(reasons);
}
