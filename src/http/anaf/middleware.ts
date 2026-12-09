import { createMiddleware } from 'hono/factory'

import { requestFaults } from '../../domain/faults.ts'
import { resolveToken } from '../../domain/tokens.ts'
import { bucharestDate } from '../../domain/time.ts'
import type { AppContext, AppEnv } from '../context.ts'
import { limits } from './responses.ts'

const BODY_LOG_LIMIT = 64 * 1024

/** The token-protected e-Factura routes: an unauthenticated body there is never read or stored. */
const PROTECTED_ROUTE =
  /^\/(?:prod|test)\/FCTEL\/rest\/(?:upload|uploadb2c|stareMesaj|listaMesajeFactura|listaMesajePaginatieFactura|descarcare)$/

const isBinary = (contentType: string | null): boolean =>
  Boolean(contentType && /zip|pdf|octet-stream/i.test(contentType))

const truncate = (text: string): string =>
  text.length > BODY_LOG_LIMIT ? `${text.slice(0, BODY_LOG_LIMIT)}\n… [truncated, ${text.length} characters]` : text

/** Shortens tokens so the log shows which one was used without handing it out; hides client secrets entirely. */
const maskSecrets = (text: string): string =>
  text
    .replace(/("(?:access_token|refresh_token)"\s*:\s*")([^"]{12})[^"]*"/g, '$1$2…"')
    .replace(/((?:^|&)(?:refresh_token|code|token)=)([^&]{0,12})[^&]*/g, '$1$2…')
    .replace(/((?:^|&)client_secret=)[^&]*/g, '$1…')

/**
 * Records every call to the ANAF surface — what the ERP sent and what it got
 * back — for the console's API log and each invoice's call history.
 */
export const apiLogMiddleware = (context: AppContext) =>
  createMiddleware<AppEnv>(async (c, next) => {
    const started = performance.now()
    const at = context.now()
    const requestContentType = c.req.header('content-type') ?? null
    const hasBody = c.req.method !== 'GET' && c.req.method !== 'HEAD'
    const isProtected = PROTECTED_ROUTE.test(c.req.path)
    // Public endpoints: tee the body now, read the copy after the handler. Protected ones: the handler
    // hands over what it read — and it only reads after the token check, so anonymous bodies are never kept.
    const requestCopy = hasBody && !isProtected ? c.req.raw.clone() : null

    await next()

    const describe = (bytes: Uint8Array) =>
      isBinary(requestContentType)
        ? `[${requestContentType} — ${bytes.length} bytes]`
        : maskSecrets(truncate(new TextDecoder().decode(bytes)))
    let requestBody: string | null = null
    if (requestCopy) {
      requestBody = describe(new Uint8Array(await requestCopy.arrayBuffer()))
    } else if (hasBody) {
      const handled = c.get('requestBody')
      requestBody = handled
        ? describe(handled)
        : c.get('principal')
          ? null
          : '[not stored: the request had no valid token]'
    }

    const responseContentType = c.res.headers.get('content-type')
    let responseBody: string | null = null
    try {
      const clone = c.res.clone()
      responseBody = isBinary(responseContentType)
        ? `[${responseContentType} — ${(await clone.arrayBuffer()).byteLength} bytes]`
        : maskSecrets(truncate(await clone.text()))
    } catch {
      responseBody = null
    }
    const url = new URL(c.req.url)
    const principal = c.get('principal')
    context.store.apiLog.insert({
      at,
      method: c.req.method,
      path: url.pathname,
      query: url.search.replace(/^\?/, ''),
      status: c.res.status,
      durationMs: Math.round(performance.now() - started),
      userId: principal?.user.id ?? null,
      clientId: principal?.token.clientId ?? c.get('clientId') ?? null,
      uploadIndex: c.get('uploadIndex') ?? null,
      requestContentType,
      requestBody,
      responseContentType,
      responseBody,
    })
  })

/**
 * Bearer-token check for the protected e-Factura endpoints, plus ANAF's
 * global cap of 1000 calls per minute and the request-level faults.
 */
export const requireAccessToken = (context: AppContext) => {
  let minute = 0
  let callsThisMinute = 0
  return createMiddleware<AppEnv>(async (c, next) => {
    const now = context.now()
    const settings = context.store.settings.get()

    const currentMinute = Math.floor(now / 60_000)
    if (currentMinute !== minute) {
      minute = currentMinute
      callsThisMinute = 0
    }
    callsThisMinute += 1
    const tooMany = () => {
      const retryAfter = Math.max(1, Math.ceil(((currentMinute + 1) * 60_000 - now) / 1000))
      return c.json({ message: 'Too Many Requests', status: '429' }, 429, { 'Retry-After': String(retryAfter) })
    }
    const invalidToken = () => {
      const status = settings.tokenErrorStatus
      return c.json({ message: status === 401 ? 'Unauthorized' : 'Forbidden', status: String(status) }, status, {
        'WWW-Authenticate': 'Bearer realm="anaf-sim", error="invalid_token"',
      })
    }
    if (settings.enforceLimits && callsThisMinute > limits.callsPerMinute) return tooMany()

    const bearer = /^Bearer\s+(\S+)/i.exec(c.req.header('authorization') ?? '')?.[1] ?? null
    const resolved = resolveToken(context.store, bearer, 'access', now)
    if ('problem' in resolved) return invalidToken()
    // Armed faults fire on a call that would otherwise succeed, never on a stray unauthenticated one.
    const fault = context.store.faults.take(requestFaults)
    if (fault === 'rate-limited') return tooMany()
    if (fault === 'token-rejected') return invalidToken()
    c.set('principal', resolved)
    await next()
  })
}

/** Daily quota check: true when the call is still within `limit` for this key today. */
export const withinDailyLimit = (context: AppContext, scope: string, key: string, limit: number): boolean => {
  if (!context.store.settings.get().enforceLimits) return true
  return context.store.counters.increment(`${bucharestDate(context.now())}|${scope}|${key}`) <= limit
}
