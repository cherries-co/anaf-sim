import type { Context } from 'hono'

import type { RuntimeConfig } from '../config.ts'
import type { AnafRelay } from '../domain/anaf-relay.ts'
import type { Processor } from '../domain/processing.ts'
import type { Store, Token, User } from '../store/store.ts'

export interface AppContext {
  store: Store
  processor: Processor
  relay: AnafRelay
  config: RuntimeConfig
  now: () => number
  log: (message: string) => void
}

export interface Principal {
  user: User
  token: Token
}

export interface AppEnv {
  Variables: {
    /** The authenticated SPV user, on protected e-Factura routes. */
    principal?: Principal
    /** The OAuth client, on the token endpoint. */
    clientId?: string
    /** The upload a request concerns — links API-log rows to invoices. */
    uploadIndex?: string
    /** The body a protected handler read, for the API log (only authenticated bodies are kept). */
    requestBody?: Uint8Array
  }
}

/** Origin the outside world reaches us at (share links, JWT issuer, connection hints). */
export const publicOrigin = (context: AppContext, c: Context): string => {
  if (context.config.publicUrl) return context.config.publicUrl
  const url = new URL(c.req.url)
  const protocol = c.req.header('x-forwarded-proto') ?? url.protocol.replace(':', '')
  const host = c.req.header('x-forwarded-host') ?? c.req.header('host') ?? url.host
  return `${protocol}://${host}`
}
