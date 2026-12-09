/**
 * Calls to ANAF's real public services (validare, transformare). They are
 * public and unauthenticated on ANAF's side too, so on a public host the
 * simulator must not become a free relay: calls share one per-minute budget,
 * bodies are capped at ANAF's 5 MB, and PDFs are cached per document.
 */
import { createHash } from 'node:crypto'

const TIMEOUT_MS = 30_000
const MAX_BODY_BYTES = 5 * 1024 * 1024
const PDF_CACHE_ENTRIES = 100

export type RelayFailure = 'throttled' | 'unreachable' | 'too-large'

export interface RelayOptions {
  baseUrl: string
  perMinute: number
  now: () => number
}

export const createAnafRelay = ({ baseUrl, perMinute, now }: RelayOptions) => {
  let minute = 0
  let used = 0
  const pdfCache = new Map<string, Uint8Array>()

  const take = (): boolean => {
    const current = Math.floor(now() / 60_000)
    if (current !== minute) {
      minute = current
      used = 0
    }
    if (used >= perMinute) return false
    used += 1
    return true
  }

  /** POSTs raw XML to a path under ANAF's public services. */
  const post = async (path: string, body: Uint8Array): Promise<Response | RelayFailure> => {
    if (body.length > MAX_BODY_BYTES) return 'too-large'
    if (!take()) return 'throttled'
    try {
      return await fetch(`${baseUrl}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      })
    } catch {
      return 'unreachable'
    }
  }

  const failureText: Record<RelayFailure, string> = {
    throttled: `The simulator's budget of ${perMinute} calls/minute to ANAF's public services is used up; try again in a minute.`,
    unreachable: "ANAF's public services are unreachable.",
    'too-large': 'Marime fisier transmis mai mare de 5 MB.',
  }

  /** ANAF's own PDF rendering of an invoice (`transformare/…/DA`, no validation), cached per document. */
  const transform = async (
    xml: Uint8Array,
    standard: 'FACT1' | 'FCN',
  ): Promise<{ pdf: Uint8Array } | { error: string; throttled?: boolean }> => {
    const key = `${standard}:${createHash('sha256').update(xml).digest('hex')}`
    const cached = pdfCache.get(key)
    if (cached) return { pdf: cached }
    const response = await post(`/prod/FCTEL/rest/transformare/${standard}/DA`, xml)
    if (typeof response === 'string') return { error: failureText[response], throttled: response === 'throttled' }
    const bytes = new Uint8Array(await response.arrayBuffer())
    if (response.ok && response.headers.get('content-type')?.includes('pdf')) {
      pdfCache.set(key, bytes)
      if (pdfCache.size > PDF_CACHE_ENTRIES) pdfCache.delete(pdfCache.keys().next().value as string)
      return { pdf: bytes }
    }
    const text = new TextDecoder().decode(bytes).slice(0, 2000)
    try {
      const payload = JSON.parse(text) as { Messages?: { message?: string }[] }
      const messages = (payload.Messages ?? []).map((entry) => entry.message).filter(Boolean)
      if (messages.length > 0) return { error: messages.join('\n') }
    } catch {
      // not JSON — fall through
    }
    return { error: `ANAF's transformare service answered HTTP ${response.status}: ${text}` }
  }

  return { post, transform, failureText }
}

export type AnafRelay = ReturnType<typeof createAnafRelay>
