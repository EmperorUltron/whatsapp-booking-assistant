import { Pool, type PoolClient, type QueryResultRow } from "pg";
import { env } from "./env";
import { AppError } from "./errors";

/**
 * Postgres access through node-postgres. Works with Neon (TLS, pooled
 * connection string) and with a local Postgres + pgvector for development.
 */
const globalForDb = globalThis as unknown as { __ragPool?: Pool };

export function pool(): Pool {
  const url = env().DATABASE_URL;
  if (!url) throw new AppError("db_unavailable", "Database is not configured.");
  if (!globalForDb.__ragPool) {
    const isLocal = /@(localhost|127\.0\.0\.1)[:/]/.test(url);
    globalForDb.__ragPool = new Pool({
      connectionString: url,
      max: 5,
      idleTimeoutMillis: 10_000,
      connectionTimeoutMillis: 8_000,
      ssl: isLocal ? undefined : { rejectUnauthorized: true },
    });
  }
  return globalForDb.__ragPool;
}

export async function query<T extends QueryResultRow>(text: string, params: unknown[] = []): Promise<T[]> {
  const res = await pool().query<T>(text, params);
  return res.rows;
}

export async function withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool().connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

export async function closePool(): Promise<void> {
  if (globalForDb.__ragPool) {
    await globalForDb.__ragPool.end();
    globalForDb.__ragPool = undefined;
  }
}

/**
 * Schema. Idempotent: safe to run on every deploy or ingest.
 * The vector dimension is fixed at migration time and must match the
 * embedding model; index_meta records which model filled the index.
 */
export function migrationSql(dim: number): string {
  if (!Number.isInteger(dim) || dim < 1 || dim > 2000) throw new Error("Invalid embedding dimension");
  return `
CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS tenants (
  id          text PRIMARY KEY,
  name        text NOT NULL
);

CREATE TABLE IF NOT EXISTS documents (
  id            text PRIMARY KEY,
  tenant_id     text NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  title         text NOT NULL,
  allowed_roles text[] NOT NULL CHECK (cardinality(allowed_roles) > 0),
  content_hash  text NOT NULL,
  updated_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS chunks (
  id            text PRIMARY KEY,
  document_id   text NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  tenant_id     text NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  allowed_roles text[] NOT NULL CHECK (cardinality(allowed_roles) > 0),
  section       text NOT NULL,
  ordinal       int  NOT NULL,
  content       text NOT NULL,
  embedding     vector(${dim}) NOT NULL
);

CREATE INDEX IF NOT EXISTS chunks_embedding_hnsw
  ON chunks USING hnsw (embedding vector_cosine_ops);
CREATE INDEX IF NOT EXISTS chunks_tenant_idx ON chunks (tenant_id);
CREATE INDEX IF NOT EXISTS chunks_roles_gin ON chunks USING gin (allowed_roles);
CREATE INDEX IF NOT EXISTS documents_tenant_idx ON documents (tenant_id);

CREATE TABLE IF NOT EXISTS index_meta (
  key   text PRIMARY KEY,
  value text NOT NULL
);
`;
}

export async function migrate(): Promise<void> {
  await pool().query(migrationSql(env().EMBEDDING_DIM));
}

export async function ping(): Promise<boolean> {
  try {
    await pool().query("SELECT 1");
    return true;
  } catch {
    return false;
  }
}
