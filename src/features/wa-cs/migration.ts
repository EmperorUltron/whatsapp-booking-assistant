import { pool } from "@/lib/core/db";

/**
 * Additive, idempotent schema. Only wa_* objects are created; nothing here
 * drops or alters tables that belong to other portfolios in the same database.
 */
export const WA_MIGRATION_SQL = `
CREATE TABLE IF NOT EXISTS wa_services (
  id           text PRIMARY KEY,
  resource     text NOT NULL CHECK (resource IN ('gigi','umum','fisio')),
  name_id      text NOT NULL,
  name_en      text NOT NULL,
  price_idr    int  NOT NULL CHECK (price_idr > 0),
  duration_min int  NOT NULL CHECK (duration_min BETWEEN 5 AND 60),
  note_id      text NOT NULL,
  note_en      text NOT NULL,
  aliases      text[] NOT NULL DEFAULT '{}',
  sort         int  NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS wa_articles (
  id       text PRIMARY KEY,
  title_id text NOT NULL,
  title_en text NOT NULL,
  body_id  text NOT NULL,
  body_en  text NOT NULL,
  sort     int  NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS wa_sessions (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash   text NOT NULL UNIQUE,
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS wa_sessions_last_seen_idx ON wa_sessions (last_seen_at);

CREATE TABLE IF NOT EXISTS wa_conversations (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  guest_session_id    uuid NOT NULL UNIQUE REFERENCES wa_sessions(id) ON DELETE CASCADE,
  status              text NOT NULL DEFAULT 'ai_active'
                      CHECK (status IN ('ai_active','handoff_requested','human_active','resolved')),
  handoff_reason      text,
  lead_name           text,
  lead_interest       text,
  lead_urgency        text CHECK (lead_urgency IN ('low','medium','high')),
  lead_preferred_time text,
  lead_score          int  NOT NULL DEFAULT 0 CHECK (lead_score BETWEEN 0 AND 100),
  rev                 bigint NOT NULL DEFAULT 1,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, guest_session_id)
);

CREATE TABLE IF NOT EXISTS wa_messages (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  conversation_id  uuid NOT NULL,
  guest_session_id uuid NOT NULL,
  role             text NOT NULL CHECK (role IN ('customer','ai','admin','system')),
  body             text NOT NULL,
  event            text,
  buttons          jsonb NOT NULL DEFAULT '[]',
  created_at       timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (conversation_id, guest_session_id)
    REFERENCES wa_conversations (id, guest_session_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS wa_messages_session_idx ON wa_messages (guest_session_id, id);

CREATE TABLE IF NOT EXISTS wa_slots (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  guest_session_id uuid NOT NULL REFERENCES wa_sessions(id) ON DELETE CASCADE,
  resource         text NOT NULL,
  slot_date        date NOT NULL,
  slot_time        text NOT NULL CHECK (slot_time ~ '^[0-2][0-9]:[0-5][0-9]$'),
  status           text NOT NULL CHECK (status IN ('available','booked')),
  UNIQUE (guest_session_id, resource, slot_date, slot_time),
  UNIQUE (id, guest_session_id)
);

CREATE TABLE IF NOT EXISTS wa_bookings (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  guest_session_id uuid NOT NULL REFERENCES wa_sessions(id) ON DELETE CASCADE,
  slot_id          bigint NOT NULL,
  service_id       text NOT NULL REFERENCES wa_services(id),
  customer_name    text NOT NULL,
  price_idr        int  NOT NULL CHECK (price_idr > 0),
  booking_code     text NOT NULL UNIQUE,
  status           text NOT NULL DEFAULT 'confirmed' CHECK (status IN ('confirmed')),
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (guest_session_id, slot_id),
  FOREIGN KEY (slot_id, guest_session_id) REFERENCES wa_slots (id, guest_session_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS wa_turns (
  id               uuid PRIMARY KEY,
  guest_session_id uuid NOT NULL REFERENCES wa_sessions(id) ON DELETE CASCADE,
  mode             text NOT NULL CHECK (mode IN ('llm','rules','blocked','locked')),
  provider         text,
  model            text,
  fallback_reason  text,
  latency_ms       int  NOT NULL,
  llm_invoked      boolean NOT NULL,
  guard            text NOT NULL,
  tokens_in        int  NOT NULL DEFAULT 0,
  tokens_out       int  NOT NULL DEFAULT 0,
  tools            jsonb NOT NULL DEFAULT '[]',
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS wa_turns_session_idx ON wa_turns (guest_session_id, created_at DESC);
`;

export async function migrateWa(): Promise<void> {
  await pool().query(WA_MIGRATION_SQL);
}
