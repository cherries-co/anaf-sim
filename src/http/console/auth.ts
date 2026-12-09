/**
 * Console access. With ANAF_SIM_ADMIN_PASSWORD unset (local dev) the console
 * is open; with it set, a session from /login (a random id kept server-side,
 * revoked by Sign out or a password change) or HTTP Basic `admin:<password>`
 * (scripts) is required. The ANAF API and the per-company SPV links never ask.
 */
import { createHmac, timingSafeEqual } from 'node:crypto'

import { type Context, Hono } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { createMiddleware } from 'hono/factory'

import { html } from '../../ui/html.ts'
import { publicPage } from '../../ui/layout.ts'
import type { AppContext, AppEnv } from '../context.ts'

const COOKIE = 'anaf_sim_console'
const SESSION_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000
const LOGIN_WINDOW_MS = 15 * 60 * 1000
const LOGIN_MAX_FAILURES = 10

const passwordFingerprint = (context: AppContext): string =>
  createHmac('sha256', context.store.settings.secret())
    .update(`console:${context.config.adminPassword ?? ''}`)
    .digest('base64url')

const safeEqual = (left: string, right: string): boolean => {
  const a = Buffer.from(left)
  const b = Buffer.from(right)
  return a.length === b.length && timingSafeEqual(a, b)
}

export const isConsoleAuthorized = (context: AppContext, c: Context): boolean => {
  const password = context.config.adminPassword
  if (!password) return true
  const session = getCookie(c, COOKIE)
  if (
    session &&
    context.store.consoleSessions.isValid(session, passwordFingerprint(context), context.now(), SESSION_MAX_AGE_MS)
  ) {
    return true
  }
  const basic = /^Basic\s+(\S+)/i.exec(c.req.header('authorization') ?? '')?.[1]
  if (basic) {
    const [, given = ''] = /^[^:]*:(.*)$/s.exec(Buffer.from(basic, 'base64').toString('utf8')) ?? []
    return safeEqual(given, password)
  }
  return false
}

export const requireConsole = (context: AppContext) =>
  createMiddleware<AppEnv>(async (c, next) => {
    if (isConsoleAuthorized(context, c)) return next()
    if (c.req.path.startsWith('/api/')) {
      return c.json({ error: 'console password required' }, 401, { 'WWW-Authenticate': 'Basic realm="anaf-sim"' })
    }
    return c.redirect(`/login?next=${encodeURIComponent(c.req.path + (new URL(c.req.url).search || ''))}`)
  })

/**
 * Refuses state-changing requests a browser sent from another site (the
 * console's forms, the admin API, /login, the certificate picker). Requests
 * without browser provenance headers — scripts, curl — pass.
 */
export const sameOriginOnly = createMiddleware<AppEnv>(async (c, next) => {
  if (c.req.method === 'GET' || c.req.method === 'HEAD') return next()
  const site = c.req.header('sec-fetch-site')
  const origin = c.req.header('origin')
  const host = c.req.header('x-forwarded-host') ?? c.req.header('host') ?? new URL(c.req.url).host
  const crossSite =
    (site !== undefined && site !== 'same-origin' && site !== 'none') ||
    (origin !== undefined && (origin === 'null' || !URL.canParse(origin) || new URL(origin).host !== host))
  if (crossSite) return c.text('Cross-site request refused', 403)
  return next()
})

/** Only a same-site path survives as a post-login destination (`/\evil.example` and the like resolve off-site). */
const safeNext = (value: string | undefined): string => {
  if (!value) return '/'
  const base = 'http://anaf-sim.invalid'
  if (!URL.canParse(value, base)) return '/'
  const url = new URL(value, base)
  return url.origin === base ? `${url.pathname}${url.search}` : '/'
}

/** Client address for login throttling (the first X-Forwarded-For hop behind a proxy). */
const clientKey = (c: Context): string =>
  c.req.header('x-forwarded-for')?.split(',')[0]?.trim() || c.req.header('x-real-ip') || 'direct'

export const loginRoutes = (context: AppContext) => {
  const app = new Hono<AppEnv>()
  const failures = new Map<string, { count: number; since: number }>()

  const page = (next: string, message: string | null) =>
    publicPage({
      title: 'Sign in · anaf-sim',
      body: html`<div class="card login">
        <h1>anaf-sim console</h1>
        <p class="subtitle">Enter the console password.</p>
        ${message ? html`<div class="notice bad">${message}</div>` : ''}
        <form method="post" action="/login">
          <input type="hidden" name="next" value="${next}" />
          <div class="field">
            <label for="password">Password</label>
            <input id="password" type="password" name="password" autofocus required />
          </div>
          <button class="primary" type="submit">Sign in</button>
        </form>
      </div>`,
    })

  app.get('/login', (c) => c.html(page(safeNext(c.req.query('next')), null).toString()))

  app.post('/login', async (c) => {
    const form = await c.req.parseBody()
    const next = safeNext(typeof form.next === 'string' ? form.next : undefined)
    const password = context.config.adminPassword
    if (!password) return c.redirect(next)
    const key = clientKey(c)
    const now = context.now()
    const record = failures.get(key)
    const recent = record && now - record.since < LOGIN_WINDOW_MS ? record : undefined
    if (recent && recent.count >= LOGIN_MAX_FAILURES) {
      return c.html(page(next, 'Too many failed attempts — try again in 15 minutes.').toString(), 429)
    }
    if (typeof form.password === 'string' && safeEqual(form.password, password)) {
      failures.delete(key)
      setCookie(c, COOKIE, context.store.consoleSessions.create(passwordFingerprint(context), now), {
        httpOnly: true,
        sameSite: 'Lax',
        secure: new URL(c.req.url).protocol === 'https:' || c.req.header('x-forwarded-proto') === 'https',
        path: '/',
        maxAge: SESSION_MAX_AGE_MS / 1000,
      })
      return c.redirect(next)
    }
    failures.set(key, { count: (recent?.count ?? 0) + 1, since: recent?.since ?? now })
    return c.html(page(next, 'Wrong password.').toString(), 401)
  })

  app.get('/logout', (c) => {
    const session = getCookie(c, COOKIE)
    if (session) context.store.consoleSessions.delete(session)
    deleteCookie(c, COOKIE, { path: '/' })
    return c.redirect('/login')
  })
  return app
}
