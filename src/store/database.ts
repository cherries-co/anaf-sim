/**
 * SQLite persistence (node:sqlite, built into Node). One file holds the whole
 * simulator state; delete it (or use Reset in the console) for a clean slate.
 */
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'

const SCHEMA = `
create table if not exists settings (
  key text primary key,
  value text not null
);

create table if not exists sequences (
  name text primary key,
  value integer not null
);

create table if not exists companies (
  cui text primary key,
  name text not null,
  vat_payer integer not null,
  registration_number text,
  address text,
  city text,
  county text,
  postal_code text,
  country text not null,
  iban text,
  source text not null,
  share_token text not null unique,
  created_at integer not null,
  updated_at integer not null
);

create table if not exists users (
  id text primary key,
  name text not null,
  serial text not null,
  cuis text not null,
  source text not null,
  created_at integer not null
);

create table if not exists apps (
  client_id text primary key,
  client_secret text not null,
  name text not null,
  redirect_uris text not null,
  source text not null,
  created_at integer not null
);

create table if not exists authorization_codes (
  code text primary key,
  client_id text not null,
  user_id text not null,
  redirect_uri text not null,
  expires_at integer not null,
  used_at integer
);

create table if not exists tokens (
  token text primary key,
  kind text not null,
  pair_id text not null,
  user_id text not null,
  client_id text not null,
  issued_at integer not null,
  expires_at integer not null,
  revoked_at integer,
  revoke_reason text
);
create index if not exists tokens_pair on tokens (pair_id);

create table if not exists uploads (
  upload_index text primary key,
  environment text not null,
  endpoint text not null,
  standard text not null,
  cif text not null,
  extern integer not null,
  autofactura integer not null,
  executare integer not null,
  xml blob not null,
  size integer not null,
  user_id text not null,
  client_id text not null,
  uploaded_at integer not null,
  process_at integer not null,
  status text not null,
  processed_at integer,
  validator text,
  errors text not null,
  forced_outcome text,
  download_id text,
  document text,
  seller_cui text,
  buyer_cui text,
  invoice_number text,
  issue_date text,
  currency text,
  payable_amount text,
  type_code text
);
create index if not exists uploads_cif on uploads (cif);
create index if not exists uploads_seller on uploads (seller_cui);
create index if not exists uploads_buyer on uploads (buyer_cui);

create table if not exists messages (
  id text primary key,
  cif text not null,
  tip text not null,
  upload_index text not null,
  detalii text not null,
  created_at integer not null
);
create index if not exists messages_cif on messages (cif, created_at);
create index if not exists messages_upload on messages (upload_index);

create table if not exists api_log (
  id integer primary key autoincrement,
  at integer not null,
  method text not null,
  path text not null,
  query text not null,
  status integer not null,
  duration_ms integer not null,
  user_id text,
  client_id text,
  upload_index text,
  request_content_type text,
  request_body text,
  response_content_type text,
  response_body text
);
create index if not exists api_log_upload on api_log (upload_index);

create table if not exists counters (
  key text primary key,
  count integer not null
);

create table if not exists console_sessions (
  id text primary key,
  password_fingerprint text not null,
  created_at integer not null
);

create table if not exists faults (
  id integer primary key autoincrement,
  kind text not null,
  created_at integer not null
);
`

/**
 * Tables a console Reset empties. Not `sequences` — numbering continues, so an
 * index the ERP still holds can never name a newer invoice — and companies,
 * users and apps lose only their non-config rows (see `Store.reset`).
 */
export const DATA_TABLES = [
  'uploads',
  'messages',
  'api_log',
  'counters',
  'faults',
  'tokens',
  'authorization_codes',
] as const

export type Row = Record<string, unknown>

export interface Database {
  readonly raw: DatabaseSync
  run(sql: string, parameters?: Record<string, SQLInputValue>): { changes: number; lastInsertRowid: number }
  get<T>(sql: string, parameters?: Record<string, SQLInputValue>): T | undefined
  all<T>(sql: string, parameters?: Record<string, SQLInputValue>): T[]
  transaction<T>(work: () => T): T
  close(): void
}

export const openDatabase = (path: string): Database => {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true })
  const raw = new DatabaseSync(path)
  raw.exec('pragma journal_mode = wal; pragma foreign_keys = on; pragma busy_timeout = 5000;')
  raw.exec(SCHEMA)

  const statements = new Map<string, ReturnType<DatabaseSync['prepare']>>()
  const prepare = (sql: string) => {
    let statement = statements.get(sql)
    if (!statement) {
      statement = raw.prepare(sql)
      statements.set(sql, statement)
    }
    return statement
  }

  let depth = 0
  return {
    raw,
    run: (sql, parameters = {}) => {
      const result = prepare(sql).run(parameters)
      return { changes: Number(result.changes), lastInsertRowid: Number(result.lastInsertRowid) }
    },
    get: <T>(sql: string, parameters: Record<string, SQLInputValue> = {}) =>
      prepare(sql).get(parameters) as T | undefined,
    all: <T>(sql: string, parameters: Record<string, SQLInputValue> = {}) => prepare(sql).all(parameters) as T[],
    transaction: <T>(work: () => T): T => {
      if (depth > 0) return work()
      raw.exec('begin immediate')
      depth += 1
      try {
        const result = work()
        raw.exec('commit')
        return result
      } catch (error) {
        raw.exec('rollback')
        throw error
      } finally {
        depth -= 1
      }
    },
    close: () => raw.close(),
  }
}
