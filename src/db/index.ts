// Hosted Postgres when DATABASE_URL is set, otherwise embedded PGlite.
import { mkdirSync } from 'node:fs';
import { config } from '../config.ts';
import { log } from '../lib/privacy.ts';

export type Db = {
  query: <T = any>(sql: string, params?: unknown[]) => Promise<T[]>;
  close: () => Promise<void>;
};

const SCHEMA = `
CREATE TABLE IF NOT EXISTS tenants (id text PRIMARY KEY, key_enc text NOT NULL);
CREATE TABLE IF NOT EXISTS shipments (
  tenant text NOT NULL, awb text NOT NULL, ndr_id text NOT NULL, brand text NOT NULL,
  reason_code text NOT NULL, courier_remark text, attempt_no int, attempted_at timestamptz NOT NULL,
  payment_mode text, cod_amount numeric, customer_name text, phone text, preferred_language text,
  address jsonb, recovery_status text NOT NULL DEFAULT 'new', created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant, awb));
CREATE TABLE IF NOT EXISTS conversations (
  id text PRIMARY KEY, tenant text NOT NULL, awb text NOT NULL, state jsonb NOT NULL,
  status text NOT NULL, language text NOT NULL, owner text NOT NULL DEFAULT 'ai',
  first_contact_at timestamptz, last_message_at timestamptz, reminder_sent_at timestamptz,
  resolved_at timestamptz, llm_input int NOT NULL DEFAULT 0, llm_output int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS conversations_shipment ON conversations (tenant, awb);
CREATE TABLE IF NOT EXISTS messages (
  id serial PRIMARY KEY, conversation_id text NOT NULL, sender text NOT NULL, text text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS messages_conversation ON messages (conversation_id, id);
CREATE TABLE IF NOT EXISTS operations (
  key text NOT NULL, tenant text NOT NULL, awb text NOT NULL, conversation_id text,
  type text NOT NULL, action jsonb NOT NULL, status text NOT NULL, attempts int NOT NULL DEFAULT 0,
  error text, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant, key));
CREATE TABLE IF NOT EXISTS events (
  id serial PRIMARY KEY, tenant text NOT NULL, awb text NOT NULL, type text NOT NULL,
  actor text NOT NULL, detail text NOT NULL DEFAULT '', created_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS events_shipment ON events (tenant, awb, id);
CREATE TABLE IF NOT EXISTS opt_outs (tenant text NOT NULL, phone_hash text NOT NULL, PRIMARY KEY (tenant, phone_hash));
CREATE TABLE IF NOT EXISTS brands (
  name text PRIMARY KEY, tone text NOT NULL DEFAULT 'friendly', allowed_actions jsonb NOT NULL,
  languages jsonb NOT NULL, reminder_enabled boolean NOT NULL DEFAULT true);
`;

export async function openDb(url = config.databaseUrl, dataDir = config.dataDir): Promise<Db> {
  if (url) {
    const { default: pg } = await import('pg');
    const target = new URL(url);
    const local = ['localhost', '127.0.0.1'].includes(target.hostname);
    target.searchParams.delete('sslmode');
    const pool = new pg.Pool({
      connectionString: target.toString(),
      max: 10,
      ssl: local ? false : { rejectUnauthorized: config.databaseSslVerify },
      // Without these a stalled connection would hang the process for good.
      connectionTimeoutMillis: 10_000,
      query_timeout: 20_000,
      keepAlive: true,
    });
    pool.on('error', (error) => log('postgres pool error', error));
    try {
      await pool.query(SCHEMA);
    } catch (error) {
      await pool.end();
      throw error;
    }
    return {
      query: async (sql, params) => (await pool.query(sql, params as any[])).rows,
      close: () => pool.end(),
    };
  }
  const { PGlite } = await import('@electric-sql/pglite');
  if (!dataDir.startsWith('memory:')) mkdirSync(dataDir, { recursive: true });
  const lite = new PGlite(dataDir);
  await lite.exec(SCHEMA);
  return {
    query: async (sql, params) => (await lite.query(sql, params as any[])).rows as any[],
    close: () => lite.close(),
  };
}
