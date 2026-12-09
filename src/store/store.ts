/**
 * Typed access to every table. Rows are mapped to camelCase records here so
 * nothing above this file touches SQL column names.
 */
import { randomBytes } from 'node:crypto'

import type { FaultKind } from '../domain/faults.ts'
import { defaultSettings, type Settings, settingsSchema } from '../domain/settings.ts'
import { DATA_TABLES, type Database, openDatabase } from './database.ts'

export type Source = 'config' | 'console' | 'invoice'

export interface Company {
  cui: string
  name: string
  vatPayer: boolean
  registrationNumber: string | null
  address: string | null
  city: string | null
  county: string | null
  postalCode: string | null
  country: string
  iban: string | null
  source: Source
  shareToken: string
  createdAt: number
  updatedAt: number
}

export type CompanyInput = Omit<Company, 'shareToken' | 'createdAt' | 'updatedAt'>

export interface User {
  id: string
  name: string
  /** Stand-in for the signing certificate's serial number (`serial` in message lists). */
  serial: string
  cuis: string[]
  source: Source
  createdAt: number
}

export interface App {
  clientId: string
  clientSecret: string
  name: string
  redirectUris: string[]
  source: Source
  createdAt: number
}

export interface AuthorizationCode {
  code: string
  clientId: string
  userId: string
  redirectUri: string
  expiresAt: number
  usedAt: number | null
}

export interface Token {
  token: string
  kind: 'access' | 'refresh'
  pairId: string
  userId: string
  clientId: string
  issuedAt: number
  expiresAt: number
  revokedAt: number | null
  revokeReason: string | null
}

export type UploadStatus = 'in prelucrare' | 'ok' | 'nok' | 'XML cu erori nepreluat de sistem'

export interface Upload {
  uploadIndex: string
  environment: 'prod' | 'test'
  endpoint: 'upload' | 'uploadb2c'
  standard: 'UBL' | 'CN' | 'CII' | 'RASP'
  cif: string
  extern: boolean
  autofactura: boolean
  executare: boolean
  xml: Uint8Array
  size: number
  userId: string
  clientId: string
  uploadedAt: number
  processAt: number
  status: UploadStatus
  processedAt: number | null
  validator: string | null
  errors: string[]
  forcedOutcome: FaultKind | null
  downloadId: string | null
  /** The parsed invoice (`InvoiceDocument`) as JSON, filled at processing time. */
  document: string | null
  sellerCui: string | null
  buyerCui: string | null
  invoiceNumber: string | null
  issueDate: string | null
  currency: string | null
  payableAmount: string | null
  typeCode: string | null
}

export type UploadSummary = Omit<Upload, 'xml' | 'document'>

export type MessageTip =
  'FACTURA TRIMISA' | 'FACTURA PRIMITA' | 'ERORI FACTURA' | 'MESAJ CUMPARATOR PRIMIT' | 'MESAJ CUMPARATOR TRANSMIS'

export interface Message {
  id: string
  /** The SPV mailbox (CIF) this message is listed under. */
  cif: string
  tip: MessageTip
  uploadIndex: string
  detalii: string
  createdAt: number
}

export interface ApiLogEntry {
  id: number
  at: number
  method: string
  path: string
  query: string
  status: number
  durationMs: number
  userId: string | null
  clientId: string | null
  uploadIndex: string | null
  requestContentType: string | null
  requestBody: string | null
  responseContentType: string | null
  responseBody: string | null
}

export interface ArmedFault {
  id: number
  kind: FaultKind
  createdAt: number
}

const bool = (value: unknown): boolean => value === 1 || value === 1n || value === true
const text = (value: unknown): string | null => (value === null || value === undefined ? null : String(value))
const integer = (value: unknown): number => Number(value)
const nullableInteger = (value: unknown): number | null =>
  value === null || value === undefined ? null : Number(value)
const jsonArray = (value: unknown): string[] => {
  const parsed: unknown = JSON.parse(String(value ?? '[]'))
  return Array.isArray(parsed) ? parsed.map(String) : []
}

type Row = Record<string, unknown>

const toCompany = (row: Row): Company => ({
  cui: String(row.cui),
  name: String(row.name),
  vatPayer: bool(row.vat_payer),
  registrationNumber: text(row.registration_number),
  address: text(row.address),
  city: text(row.city),
  county: text(row.county),
  postalCode: text(row.postal_code),
  country: String(row.country),
  iban: text(row.iban),
  source: String(row.source) as Source,
  shareToken: String(row.share_token),
  createdAt: integer(row.created_at),
  updatedAt: integer(row.updated_at),
})

const toUser = (row: Row): User => ({
  id: String(row.id),
  name: String(row.name),
  serial: String(row.serial),
  cuis: jsonArray(row.cuis),
  source: String(row.source) as Source,
  createdAt: integer(row.created_at),
})

const toApp = (row: Row): App => ({
  clientId: String(row.client_id),
  clientSecret: String(row.client_secret),
  name: String(row.name),
  redirectUris: jsonArray(row.redirect_uris),
  source: String(row.source) as Source,
  createdAt: integer(row.created_at),
})

const toToken = (row: Row): Token => ({
  token: String(row.token),
  kind: String(row.kind) as Token['kind'],
  pairId: String(row.pair_id),
  userId: String(row.user_id),
  clientId: String(row.client_id),
  issuedAt: integer(row.issued_at),
  expiresAt: integer(row.expires_at),
  revokedAt: nullableInteger(row.revoked_at),
  revokeReason: text(row.revoke_reason),
})

const toUploadSummary = (row: Row): UploadSummary => ({
  uploadIndex: String(row.upload_index),
  environment: String(row.environment) as Upload['environment'],
  endpoint: String(row.endpoint) as Upload['endpoint'],
  standard: String(row.standard) as Upload['standard'],
  cif: String(row.cif),
  extern: bool(row.extern),
  autofactura: bool(row.autofactura),
  executare: bool(row.executare),
  size: integer(row.size),
  userId: String(row.user_id),
  clientId: String(row.client_id),
  uploadedAt: integer(row.uploaded_at),
  processAt: integer(row.process_at),
  status: String(row.status) as UploadStatus,
  processedAt: nullableInteger(row.processed_at),
  validator: text(row.validator),
  errors: jsonArray(row.errors),
  forcedOutcome: text(row.forced_outcome) as FaultKind | null,
  downloadId: text(row.download_id),
  sellerCui: text(row.seller_cui),
  buyerCui: text(row.buyer_cui),
  invoiceNumber: text(row.invoice_number),
  issueDate: text(row.issue_date),
  currency: text(row.currency),
  payableAmount: text(row.payable_amount),
  typeCode: text(row.type_code),
})

const toUpload = (row: Row): Upload => ({
  ...toUploadSummary(row),
  xml: row.xml as Uint8Array,
  document: text(row.document),
})

const toMessage = (row: Row): Message => ({
  id: String(row.id),
  cif: String(row.cif),
  tip: String(row.tip) as MessageTip,
  uploadIndex: String(row.upload_index),
  detalii: String(row.detalii),
  createdAt: integer(row.created_at),
})

const toApiLogEntry = (row: Row): ApiLogEntry => ({
  id: integer(row.id),
  at: integer(row.at),
  method: String(row.method),
  path: String(row.path),
  query: String(row.query),
  status: integer(row.status),
  durationMs: integer(row.duration_ms),
  userId: text(row.user_id),
  clientId: text(row.client_id),
  uploadIndex: text(row.upload_index),
  requestContentType: text(row.request_content_type),
  requestBody: text(row.request_body),
  responseContentType: text(row.response_content_type),
  responseBody: text(row.response_body),
})

/** Columns of `uploads` without the heavy ones (XML bytes and parsed document). */
const UPLOAD_SUMMARY_COLUMNS = `upload_index, environment, endpoint, standard, cif, extern, autofactura, executare, size,
  user_id, client_id, uploaded_at, process_at, status, processed_at, validator, errors, forced_outcome, download_id,
  seller_cui, buyer_cui, invoice_number, issue_date, currency, payable_amount, type_code`

/** Where numbering starts — real ANAF ids are 10-digit numbers in these ranges. */
const SEQUENCE_STARTS = { upload: 5_100_000_000, download: 3_100_000_000 } as const

const API_LOG_RETENTION = 20_000

export const newShareToken = (): string => randomBytes(18).toString('base64url')

export type Store = ReturnType<typeof createStore>

export const createStore = (path: string) => {
  const database: Database = openDatabase(path)

  const nextId = (name: keyof typeof SEQUENCE_STARTS): string =>
    database.transaction(() => {
      const current = database.get<{ value: number }>('select value from sequences where name = $name', { name })
      const value = current ? Number(current.value) + 1 : SEQUENCE_STARTS[name]
      database.run(
        'insert into sequences (name, value) values ($name, $value) on conflict (name) do update set value = $value',
        { name, value },
      )
      return String(value)
    })

  const settings = {
    get: (): Settings => {
      const row = database.get<{ value: string }>("select value from settings where key = 'settings'")
      if (!row) return defaultSettings
      const parsed = settingsSchema.partial().safeParse(JSON.parse(row.value))
      return { ...defaultSettings, ...(parsed.success ? parsed.data : {}) }
    },
    update: (patch: Partial<Settings>): Settings => {
      const next = settingsSchema.parse({ ...settings.get(), ...patch })
      database.run(
        "insert into settings (key, value) values ('settings', $value) on conflict (key) do update set value = $value",
        { value: JSON.stringify(next) },
      )
      return next
    },
    /** A per-installation secret (token signatures, console sessions), created on first use. */
    secret: (): string => {
      const row = database.get<{ value: string }>("select value from settings where key = 'secret'")
      if (row) return row.value
      const value = randomBytes(32).toString('base64url')
      database.run("insert into settings (key, value) values ('secret', $value)", { value })
      return value
    },
  }

  const companies = {
    list: (): Company[] => database.all<Row>('select * from companies order by name collate nocase').map(toCompany),
    get: (cui: string): Company | undefined => {
      const row = database.get<Row>('select * from companies where cui = $cui', { cui })
      return row ? toCompany(row) : undefined
    },
    byShareToken: (shareToken: string): Company | undefined => {
      const row = database.get<Row>('select * from companies where share_token = $shareToken', { shareToken })
      return row ? toCompany(row) : undefined
    },
    upsert: (input: CompanyInput, now: number): Company => {
      database.run(
        `insert into companies (cui, name, vat_payer, registration_number, address, city, county, postal_code, country,
           iban, source, share_token, created_at, updated_at)
         values ($cui, $name, $vatPayer, $registrationNumber, $address, $city, $county, $postalCode, $country, $iban,
           $source, $shareToken, $now, $now)
         on conflict (cui) do update set name = $name, vat_payer = $vatPayer, registration_number = $registrationNumber,
           address = $address, city = $city, county = $county, postal_code = $postalCode, country = $country,
           iban = $iban, source = $source, updated_at = $now`,
        {
          cui: input.cui,
          name: input.name,
          vatPayer: input.vatPayer ? 1 : 0,
          registrationNumber: input.registrationNumber,
          address: input.address,
          city: input.city,
          county: input.county,
          postalCode: input.postalCode,
          country: input.country,
          iban: input.iban,
          source: input.source,
          shareToken: newShareToken(),
          now,
        },
      )
      return companies.get(input.cui) as Company
    },
    regenerateShareToken: (cui: string): void => {
      database.run('update companies set share_token = $token where cui = $cui', { cui, token: newShareToken() })
    },
    delete: (cui: string): void => {
      database.run('delete from companies where cui = $cui', { cui })
    },
  }

  const users = {
    list: (): User[] => database.all<Row>('select * from users order by name collate nocase').map(toUser),
    get: (id: string): User | undefined => {
      const row = database.get<Row>('select * from users where id = $id', { id })
      return row ? toUser(row) : undefined
    },
    upsert: (input: Omit<User, 'serial' | 'createdAt'>, now: number): User => {
      database.run(
        `insert into users (id, name, serial, cuis, source, created_at)
         values ($id, $name, $serial, $cuis, $source, $now)
         on conflict (id) do update set name = $name, cuis = $cuis, source = $source`,
        {
          id: input.id,
          name: input.name,
          serial: randomBytes(8).toString('hex').toUpperCase(),
          cuis: JSON.stringify([...new Set(input.cuis)]),
          source: input.source,
          now,
        },
      )
      return users.get(input.id) as User
    },
    delete: (id: string): void => {
      database.run('delete from users where id = $id', { id })
    },
  }

  const apps = {
    list: (): App[] => database.all<Row>('select * from apps order by created_at').map(toApp),
    get: (clientId: string): App | undefined => {
      const row = database.get<Row>('select * from apps where client_id = $clientId', { clientId })
      return row ? toApp(row) : undefined
    },
    upsert: (input: Omit<App, 'createdAt'>, now: number): App => {
      database.run(
        `insert into apps (client_id, client_secret, name, redirect_uris, source, created_at)
         values ($clientId, $clientSecret, $name, $redirectUris, $source, $now)
         on conflict (client_id) do update set client_secret = $clientSecret, name = $name,
           redirect_uris = $redirectUris, source = $source`,
        {
          clientId: input.clientId,
          clientSecret: input.clientSecret,
          name: input.name,
          redirectUris: JSON.stringify(input.redirectUris),
          source: input.source,
          now,
        },
      )
      return apps.get(input.clientId) as App
    },
    delete: (clientId: string): void => {
      database.run('delete from apps where client_id = $clientId', { clientId })
    },
  }

  const authorizationCodes = {
    create: (input: Omit<AuthorizationCode, 'usedAt'>): void => {
      database.run(
        `insert into authorization_codes (code, client_id, user_id, redirect_uri, expires_at)
         values ($code, $clientId, $userId, $redirectUri, $expiresAt)`,
        { ...input },
      )
    },
    /** Marks the code used and returns it — a code works exactly once. */
    consume: (code: string, now: number): AuthorizationCode | undefined =>
      database.transaction(() => {
        const row = database.get<Row>('select * from authorization_codes where code = $code', { code })
        if (!row) return undefined
        database.run('update authorization_codes set used_at = $now where code = $code and used_at is null', {
          code,
          now,
        })
        return {
          code: String(row.code),
          clientId: String(row.client_id),
          userId: String(row.user_id),
          redirectUri: String(row.redirect_uri),
          expiresAt: integer(row.expires_at),
          usedAt: nullableInteger(row.used_at),
        }
      }),
  }

  const tokens = {
    insert: (token: Omit<Token, 'revokedAt' | 'revokeReason'>): void => {
      database.run(
        `insert into tokens (token, kind, pair_id, user_id, client_id, issued_at, expires_at)
         values ($token, $kind, $pairId, $userId, $clientId, $issuedAt, $expiresAt)`,
        { ...token },
      )
    },
    get: (token: string): Token | undefined => {
      const row = database.get<Row>('select * from tokens where token = $token', { token })
      return row ? toToken(row) : undefined
    },
    revokePair: (pairId: string, reason: string, now: number): void => {
      database.run(
        'update tokens set revoked_at = $now, revoke_reason = $reason where pair_id = $pairId and revoked_at is null',
        { pairId, reason, now },
      )
    },
    /** Live token pairs (one row per pair, its access token), newest first. */
    listPairs: (): Token[] =>
      database.all<Row>("select * from tokens where kind = 'access' order by issued_at desc limit 500").map(toToken),
  }

  const uploads = {
    insert: (upload: Upload): void => {
      database.run(
        `insert into uploads (upload_index, environment, endpoint, standard, cif, extern, autofactura, executare, xml,
           size, user_id, client_id, uploaded_at, process_at, status, errors, forced_outcome)
         values ($uploadIndex, $environment, $endpoint, $standard, $cif, $extern, $autofactura, $executare, $xml,
           $size, $userId, $clientId, $uploadedAt, $processAt, $status, $errors, $forcedOutcome)`,
        {
          uploadIndex: upload.uploadIndex,
          environment: upload.environment,
          endpoint: upload.endpoint,
          standard: upload.standard,
          cif: upload.cif,
          extern: upload.extern ? 1 : 0,
          autofactura: upload.autofactura ? 1 : 0,
          executare: upload.executare ? 1 : 0,
          xml: upload.xml,
          size: upload.size,
          userId: upload.userId,
          clientId: upload.clientId,
          uploadedAt: upload.uploadedAt,
          processAt: upload.processAt,
          status: upload.status,
          errors: JSON.stringify(upload.errors),
          forcedOutcome: upload.forcedOutcome,
        },
      )
    },
    get: (uploadIndex: string): Upload | undefined => {
      const row = database.get<Row>('select * from uploads where upload_index = $uploadIndex', { uploadIndex })
      return row ? toUpload(row) : undefined
    },
    /** Uploads that are due for processing. */
    due: (now: number): UploadSummary[] =>
      database
        .all<Row>(
          `select ${UPLOAD_SUMMARY_COLUMNS} from uploads
           where status = 'in prelucrare' and process_at <= $now and (forced_outcome is null or forced_outcome != 'stuck')
           order by process_at`,
          { now },
        )
        .map(toUploadSummary),
    list: (filter: { cui?: string; status?: string; limit?: number } = {}): UploadSummary[] =>
      database
        .all<Row>(
          `select ${UPLOAD_SUMMARY_COLUMNS} from uploads
           where ($cui is null or cif = $cui or seller_cui = $cui or buyer_cui = $cui)
             and ($status is null or status = $status)
           order by uploaded_at desc limit $limit`,
          { cui: filter.cui ?? null, status: filter.status ?? null, limit: filter.limit ?? 500 },
        )
        .map(toUploadSummary),
    /** An earlier accepted upload of the same invoice (ANAF's duplicate check). */
    findAcceptedDuplicate: (sellerCui: string, invoiceNumber: string, issueDate: string, exceptIndex: string) => {
      const row = database.get<Row>(
        `select ${UPLOAD_SUMMARY_COLUMNS} from uploads
         where status = 'ok' and seller_cui = $sellerCui and invoice_number = $invoiceNumber
           and issue_date = $issueDate and upload_index != $exceptIndex
         order by uploaded_at limit 1`,
        { sellerCui, invoiceNumber, issueDate, exceptIndex },
      )
      return row ? toUploadSummary(row) : undefined
    },
    complete: (
      uploadIndex: string,
      outcome: {
        status: UploadStatus
        processedAt: number
        validator: string
        errors: string[]
        downloadId: string | null
        document: string | null
        sellerCui: string | null
        buyerCui: string | null
        invoiceNumber: string | null
        issueDate: string | null
        currency: string | null
        payableAmount: string | null
        typeCode: string | null
      },
    ): void => {
      database.run(
        `update uploads set status = $status, processed_at = $processedAt, validator = $validator, errors = $errors,
           download_id = $downloadId, document = $document, seller_cui = $sellerCui, buyer_cui = $buyerCui,
           invoice_number = $invoiceNumber, issue_date = $issueDate, currency = $currency,
           payable_amount = $payableAmount, type_code = $typeCode
         where upload_index = $uploadIndex`,
        { uploadIndex, ...outcome, errors: JSON.stringify(outcome.errors) },
      )
    },
    /** Makes every pending upload due now (console "Process now"). */
    expedite: (now: number): void => {
      database.run(
        "update uploads set process_at = $now where status = 'in prelucrare' and (forced_outcome is null or forced_outcome != 'stuck')",
        { now },
      )
    },
    /** Lets stuck uploads (fault `stuck`) be processed again. */
    releaseStuck: (now: number): void => {
      database.run(
        "update uploads set forced_outcome = null, process_at = $now where status = 'in prelucrare' and forced_outcome = 'stuck'",
        { now },
      )
    },
    counts: (): Record<UploadStatus, number> => {
      const counts: Record<UploadStatus, number> = {
        'in prelucrare': 0,
        ok: 0,
        nok: 0,
        'XML cu erori nepreluat de sistem': 0,
      }
      for (const row of database.all<{ status: UploadStatus; total: number }>(
        'select status, count(*) as total from uploads group by status',
      )) {
        counts[row.status] = Number(row.total)
      }
      return counts
    },
  }

  const messages = {
    insert: (message: Message): void => {
      database.run(
        `insert into messages (id, cif, tip, upload_index, detalii, created_at)
         values ($id, $cif, $tip, $uploadIndex, $detalii, $createdAt)`,
        { ...message },
      )
    },
    get: (id: string): Message | undefined => {
      const row = database.get<Row>('select * from messages where id = $id', { id })
      return row ? toMessage(row) : undefined
    },
    /** A mailbox's messages in a time window, newest first. */
    forCif: (cif: string, from: number, to: number, tips: readonly MessageTip[] | null): Message[] =>
      database
        .all<Row>(
          `select * from messages where cif = $cif and created_at >= $from and created_at <= $to
           order by created_at desc, id desc`,
          { cif, from, to },
        )
        .map(toMessage)
        .filter((message) => tips === null || tips.includes(message.tip)),
    forUpload: (uploadIndex: string): Message[] =>
      database
        .all<Row>('select * from messages where upload_index = $uploadIndex order by id', { uploadIndex })
        .map(toMessage),
    countForCif: (cif: string): number =>
      Number(
        database.get<{ total: number }>('select count(*) as total from messages where cif = $cif', { cif })?.total,
      ),
  }

  const apiLog = {
    insert: (entry: Omit<ApiLogEntry, 'id'>): number => {
      const { lastInsertRowid } = database.run(
        `insert into api_log (at, method, path, query, status, duration_ms, user_id, client_id, upload_index,
           request_content_type, request_body, response_content_type, response_body)
         values ($at, $method, $path, $query, $status, $durationMs, $userId, $clientId, $uploadIndex,
           $requestContentType, $requestBody, $responseContentType, $responseBody)`,
        { ...entry },
      )
      if (lastInsertRowid % 500 === 0) {
        database.run('delete from api_log where id <= $cutoff', { cutoff: lastInsertRowid - API_LOG_RETENTION })
      }
      return lastInsertRowid
    },
    get: (id: number): ApiLogEntry | undefined => {
      const row = database.get<Row>('select * from api_log where id = $id', { id })
      return row ? toApiLogEntry(row) : undefined
    },
    list: (filter: { path?: string; status?: number; uploadIndex?: string; limit?: number } = {}): ApiLogEntry[] =>
      database
        .all<Row>(
          `select id, at, method, path, query, status, duration_ms, user_id, client_id, upload_index,
             request_content_type, response_content_type
           from api_log
           where ($path is null or path like '%' || $path || '%')
             and ($status is null or status = $status)
             and ($uploadIndex is null or upload_index = $uploadIndex)
           order by id desc limit $limit`,
          {
            path: filter.path ?? null,
            status: filter.status ?? null,
            uploadIndex: filter.uploadIndex ?? null,
            limit: filter.limit ?? 300,
          },
        )
        .map(toApiLogEntry),
  }

  const counters = {
    /** Increments and returns the new count. */
    increment: (key: string): number =>
      Number(
        database.get<{ count: number }>(
          `insert into counters (key, count) values ($key, 1)
           on conflict (key) do update set count = count + 1 returning count`,
          { key },
        )?.count,
      ),
    /** Drops buckets of other days (keys start with the `yyyy-MM-dd` day). */
    pruneExcept: (day: string): void => {
      database.run("delete from counters where key not like $prefix || '%'", { prefix: day })
    },
  }

  const consoleSessions = {
    create: (passwordFingerprint: string, now: number): string => {
      const id = randomBytes(32).toString('base64url')
      database.run(
        'insert into console_sessions (id, password_fingerprint, created_at) values ($id, $passwordFingerprint, $now)',
        { id, passwordFingerprint, now },
      )
      database.run('delete from console_sessions where created_at < $cutoff', { cutoff: now - 90 * 86_400_000 })
      return id
    },
    /** A session is valid while it exists, is younger than `maxAgeMs` and the password has not changed. */
    isValid: (id: string, passwordFingerprint: string, now: number, maxAgeMs: number): boolean =>
      Boolean(
        database.get(
          `select 1 from console_sessions
           where id = $id and password_fingerprint = $passwordFingerprint and created_at > $cutoff`,
          { id, passwordFingerprint, cutoff: now - maxAgeMs },
        ),
      ),
    delete: (id: string): void => {
      database.run('delete from console_sessions where id = $id', { id })
    },
  }

  const faults = {
    list: (): ArmedFault[] =>
      database.all<Row>('select * from faults order by id').map((row) => ({
        id: integer(row.id),
        kind: String(row.kind) as FaultKind,
        createdAt: integer(row.created_at),
      })),
    arm: (kind: FaultKind, now: number): void => {
      database.run('insert into faults (kind, created_at) values ($kind, $now)', { kind, now })
    },
    /** Removes and returns the oldest armed fault among `kinds`. */
    take: (kinds: readonly FaultKind[]): FaultKind | null =>
      database.transaction(() => {
        const armed = faults.list().find((fault) => kinds.includes(fault.kind))
        if (!armed) return null
        database.run('delete from faults where id = $id', { id: armed.id })
        return armed.kind
      }),
    clear: (): void => {
      database.run('delete from faults')
    },
  }

  return {
    database,
    nextId,
    settings,
    companies,
    users,
    apps,
    authorizationCodes,
    tokens,
    uploads,
    messages,
    apiLog,
    counters,
    consoleSessions,
    faults,
    /**
     * Wipes invoices, messages, tokens, the log, counters and faults, plus the
     * companies, users and apps not declared in the config. Kept: settings,
     * the installation secret, id numbering, and config entities with their
     * SPV links.
     */
    reset: (): void => {
      database.transaction(() => {
        for (const table of DATA_TABLES) database.run(`delete from ${table}`)
        for (const table of ['companies', 'users', 'apps'])
          database.run(`delete from ${table} where source != 'config'`)
      })
    },
    close: () => database.close(),
  }
}
