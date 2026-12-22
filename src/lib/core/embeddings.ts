import { embed, embedMany } from "ai";
import { createGoogleGenerativeAI, type GoogleEmbeddingModelOptions } from "@ai-sdk/google";
import { env } from "./env";
import { contentTerms } from "./text";

export type EmbedPurpose = "document" | "query";

export interface Embedder {
  /** Stored in index_meta; the query side must match the indexing side. */
  readonly id: string;
  readonly dim: number;
  embed(texts: string[], purpose: EmbedPurpose): Promise<number[][]>;
}

function l2normalize(v: number[]): number[] {
  const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0));
  return norm === 0 ? v : v.map((x) => x / norm);
}

/** Gemini embeddings (free tier) through the AI SDK Google provider. */
class GeminiEmbedder implements Embedder {
  readonly id: string;
  readonly dim: number;
  private readonly apiKey: string;
  private readonly model: string;

  constructor(apiKey: string, model: string, dim: number) {
    this.apiKey = apiKey;
    this.model = model;
    this.dim = dim;
    this.id = `gemini:${model}:${dim}`;
  }

  async embed(texts: string[], purpose: EmbedPurpose): Promise<number[][]> {
    const google = createGoogleGenerativeAI({ apiKey: this.apiKey });
    const model = google.embedding(this.model);
    const providerOptions = {
      google: {
        outputDimensionality: this.dim,
        taskType: purpose === "query" ? "RETRIEVAL_QUERY" : "RETRIEVAL_DOCUMENT",
      } satisfies GoogleEmbeddingModelOptions,
    };
    const abortSignal = AbortSignal.timeout(env().LLM_TIMEOUT_MS * 2);
    if (texts.length === 1) {
      const { embedding } = await embed({ model, value: texts[0], providerOptions, abortSignal });
      return [l2normalize(embedding)];
    }
    const { embeddings } = await embedMany({ model, values: texts, providerOptions, abortSignal, maxParallelCalls: 2 });
    // Truncated gemini-embedding-001 vectors are not unit length: normalize for cosine.
    return embeddings.map(l2normalize);
  }
}

/**
 * Keyless fallback: deterministic signed feature hashing over content terms
 * and bigrams. Lexical, not semantic. It exists so the demo, the ingest and
 * the security tests run with zero API keys; it is labeled in the UI.
 */
export class LocalHashEmbedder implements Embedder {
  readonly id: string;
  readonly dim: number;

  constructor(dim: number) {
    this.dim = dim;
    this.id = `local-hash-v1:${dim}`;
  }

  private static hash(s: string): number {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  embedOne(text: string): number[] {
    const v = new Array<number>(this.dim).fill(0);
    const terms = contentTerms(text, { translate: true });
    const features = [...terms, ...terms.slice(1).map((t, i) => `${terms[i]}_${t}`)];
    for (const f of features) {
      const h = LocalHashEmbedder.hash(f);
      const weight = f.includes("_") ? 0.5 : 1;
      v[h % this.dim] += (h & 0x80000000 ? -1 : 1) * weight;
    }
    return l2normalize(v);
  }

  // Symmetric model: documents and queries are embedded the same way.
  async embed(texts: string[], _purpose?: EmbedPurpose): Promise<number[][]> {
    void _purpose;
    return texts.map((t) => this.embedOne(t));
  }
}

export function getEmbedder(): Embedder {
  const e = env();
  if (e.GOOGLE_GENERATIVE_AI_API_KEY) {
    return new GeminiEmbedder(e.GOOGLE_GENERATIVE_AI_API_KEY, e.GEMINI_EMBEDDING_MODEL, e.EMBEDDING_DIM);
  }
  return new LocalHashEmbedder(e.EMBEDDING_DIM);
}

export function cosine(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na === 0 || nb === 0 ? 0 : dot / Math.sqrt(na * nb);
}

/** pgvector literal, e.g. "[0.1,0.2]". Numbers only, so safe to pass as a bound parameter. */
export function toVectorLiteral(v: number[]): string {
  return `[${v.map((x) => (Number.isFinite(x) ? x : 0)).join(",")}]`;
}
