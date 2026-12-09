/**
 * OAuth2 on logincert.anaf.ro: `/anaf-oauth2/v1/{authorize,token,revoke}`.
 *
 * `authorize` stands in for the certificate login: instead of a USB token the
 * browser picks one of the configured SPV users. `identity_id=<user id>` skips
 * the page (headless tests).
 */
import { randomBytes } from 'node:crypto'

import { Hono, type Context } from 'hono'

import { normalizeCui } from '../../domain/cui.ts'
import { issueTokenPair, resolveToken } from '../../domain/tokens.ts'
import type { App } from '../../store/store.ts'
import { html } from '../../ui/html.ts'
import { publicPage } from '../../ui/layout.ts'
import { type AppContext, type AppEnv, publicOrigin } from '../context.ts'
import { isConsoleAuthorized } from '../console/auth.ts'

const CODE_LIFETIME_MS = 60_000

interface AuthorizeRequest {
  responseType: string | undefined
  clientId: string | undefined
  redirectUri: string | undefined
  state: string | undefined
}

const oauthError = (c: Context, error: string, description: string, status: 400 | 401 = 400) =>
  c.json({ error, error_description: description }, status, { 'Cache-Control': 'no-store' })

/** Client credentials from HTTP Basic (what ANAF documents) or the form body. */
const clientCredentials = (c: Context, form: Record<string, unknown>): { clientId?: string; clientSecret?: string } => {
  const basic = /^Basic\s+(\S+)/i.exec(c.req.header('authorization') ?? '')?.[1]
  if (basic) {
    const decoded = Buffer.from(basic, 'base64').toString('utf8')
    const separator = decoded.indexOf(':')
    if (separator > 0) {
      // RFC 6749 form-encodes Basic credentials; most clients (the ERP too) send them raw. Accept both.
      const decode = (value: string) => {
        try {
          return decodeURIComponent(value)
        } catch {
          return value
        }
      }
      return { clientId: decode(decoded.slice(0, separator)), clientSecret: decode(decoded.slice(separator + 1)) }
    }
  }
  return {
    clientId: typeof form.client_id === 'string' ? form.client_id : undefined,
    clientSecret: typeof form.client_secret === 'string' ? form.client_secret : undefined,
  }
}

const redirectWith = (redirectUri: string, parameters: Record<string, string | undefined>): string => {
  const url = new URL(redirectUri)
  for (const [key, value] of Object.entries(parameters)) if (value !== undefined) url.searchParams.set(key, value)
  return url.toString()
}

export const oauthRoutes = (context: AppContext) => {
  const { store } = context
  const app = new Hono<AppEnv>()

  const errorPage = (c: Context, message: string) =>
    c.html(
      publicPage({
        title: 'Autentificare · ANAF (simulator)',
        body: html`<div class="card login">
          <h1>Cerere de autorizare invalidă</h1>
          <div class="notice bad">${message}</div>
        </div>`,
      }).toString(),
      400,
    )

  /** Validates client + redirect URI; on failure an error page (never a redirect to an unverified URI). */
  const checkRequest = (request: AuthorizeRequest): { app: App; redirectUri: string } | { error: string } => {
    if (request.responseType !== 'code') return { error: 'response_type must be "code".' }
    if (!request.clientId) return { error: 'client_id is missing.' }
    const registered = store.apps.get(request.clientId)
    if (!registered) return { error: `No application is registered with client_id "${request.clientId}".` }
    if (!request.redirectUri) return { error: 'redirect_uri is missing.' }
    if (!registered.redirectUris.includes(request.redirectUri)) {
      return { error: `redirect_uri "${request.redirectUri}" is not registered for ${registered.name}.` }
    }
    return { app: registered, redirectUri: request.redirectUri }
  }

  const issueCode = (clientId: string, userId: string, redirectUri: string): string => {
    const code = randomBytes(24).toString('base64url')
    store.authorizationCodes.create({
      code,
      clientId,
      userId,
      redirectUri,
      expiresAt: context.now() + CODE_LIFETIME_MS,
    })
    return code
  }

  const loginPage = (c: Context, request: AuthorizeRequest, registered: App, notice?: string) => {
    const users = store.users.list()
    const canCreate = isConsoleAuthorized(context, c)
    const hidden = html`<input type="hidden" name="response_type" value="code" />
      <input type="hidden" name="client_id" value="${request.clientId}" />
      <input type="hidden" name="redirect_uri" value="${request.redirectUri}" />
      <input type="hidden" name="state" value="${request.state ?? ''}" />`
    return c.html(
      publicPage({
        title: 'Autentificare cu certificat · ANAF (simulator)',
        body: html`<div class="card" style="max-width: 640px; margin: 40px auto">
          <h1>Autentificare cu certificat digital</h1>
          <p class="subtitle">
            Aplicația <strong>${registered.name}</strong> cere acces la e-Factura. Alegeți certificatul cu care vă
            autentificați.
          </p>
          ${notice ? html`<div class="notice bad">${notice}</div>` : ''}
          ${
            users.length === 0
              ? html`<div class="notice warn">
                  Nu există niciun utilizator SPV. Adăugați unul în fișierul de configurare sau în consola
                  simulatorului.
                </div>`
              : users.map(
                  (user) =>
                    html`<form method="post" action="/anaf-oauth2/v1/authorize" class="user-option">
                      ${hidden}
                      <input type="hidden" name="user_id" value="${user.id}" />
                      <div>
                        <div>
                          <strong>${user.name}</strong> <span class="muted small mono">serial ${user.serial}</span>
                        </div>
                        <div class="small muted">
                          Drept SPV pentru:
                          ${user.cuis.length > 0 ? user.cuis.map((cui) => `RO${cui}`).join(', ') : 'niciun CIF'}
                        </div>
                      </div>
                      <button class="primary" type="submit">Autentificare</button>
                    </form>`,
                )
          }
          ${
            canCreate
              ? html`<details style="margin-top: 16px">
                  <summary>Utilizator nou</summary>
                  <form method="post" action="/anaf-oauth2/v1/authorize">
                    ${hidden}
                    <input type="hidden" name="create" value="1" />
                    <div class="form-row">
                      <div class="field">
                        <label>Nume</label><input type="text" name="name" required placeholder="Ion Popescu" />
                      </div>
                      <div class="field">
                        <label>CIF-uri cu drept SPV</label
                        ><input type="text" name="cuis" placeholder="12345674, 23456783" />
                      </div>
                    </div>
                    <button class="primary" type="submit">Creează și autentifică</button>
                  </form>
                </details>`
              : ''
          }
          <form method="post" action="/anaf-oauth2/v1/authorize" style="margin-top: 16px">
            ${hidden}
            <input type="hidden" name="cancel" value="1" />
            <button type="submit">Renunță</button>
          </form>
        </div>`,
      }).toString(),
    )
  }

  app.get('/anaf-oauth2/v1/authorize', (c) => {
    const request: AuthorizeRequest = {
      responseType: c.req.query('response_type'),
      clientId: c.req.query('client_id'),
      redirectUri: c.req.query('redirect_uri'),
      state: c.req.query('state'),
    }
    const checked = checkRequest(request)
    if ('error' in checked) return errorPage(c, checked.error)
    c.set('clientId', checked.app.clientId)
    const identityId = c.req.query('identity_id')
    if (identityId) {
      const user = store.users.get(identityId)
      if (!user) return errorPage(c, `identity_id "${identityId}" is not a configured SPV user.`)
      const code = issueCode(checked.app.clientId, user.id, checked.redirectUri)
      return c.redirect(redirectWith(checked.redirectUri, { code, state: request.state }), 302)
    }
    return loginPage(c, request, checked.app)
  })

  app.post('/anaf-oauth2/v1/authorize', async (c) => {
    const form = await c.req.parseBody()
    const field = (name: string) => (typeof form[name] === 'string' ? (form[name] as string) : undefined)
    const request: AuthorizeRequest = {
      responseType: field('response_type'),
      clientId: field('client_id'),
      redirectUri: field('redirect_uri'),
      state: field('state') || undefined,
    }
    const checked = checkRequest(request)
    if ('error' in checked) return errorPage(c, checked.error)
    c.set('clientId', checked.app.clientId)
    if (field('cancel')) {
      return c.redirect(
        redirectWith(checked.redirectUri, {
          error: 'access_denied',
          error_description: 'Autentificarea a fost anulata',
          state: request.state,
        }),
        302,
      )
    }
    let userId = field('user_id')
    if (field('create')) {
      if (!isConsoleAuthorized(context, c)) return loginPage(c, request, checked.app, 'Sign in to the console first.')
      const name = field('name')?.trim()
      const cuis = (field('cuis') ?? '').split(/[\s,;]+/).filter(Boolean)
      const normalized = cuis.map((cui) => normalizeCui(cui))
      if (!name || normalized.some((cui) => cui === null)) {
        return loginPage(c, request, checked.app, 'Numele este obligatoriu, iar CIF-urile trebuie să fie numerice.')
      }
      const id =
        name
          .toLowerCase()
          .normalize('NFD')
          .replace(/[^a-z0-9]+/g, '.')
          .replace(/^\.|\.$/g, '') || 'user'
      const uniqueId = store.users.get(id) ? `${id}.${randomBytes(2).toString('hex')}` : id
      userId = store.users.upsert(
        { id: uniqueId, name, cuis: normalized as string[], source: 'console' },
        context.now(),
      ).id
    }
    const user = userId ? store.users.get(userId) : undefined
    if (!user) return loginPage(c, request, checked.app, 'Utilizatorul ales nu mai există.')
    const code = issueCode(checked.app.clientId, user.id, checked.redirectUri)
    return c.redirect(redirectWith(checked.redirectUri, { code, state: request.state }), 302)
  })

  app.post('/anaf-oauth2/v1/token', async (c) => {
    const now = context.now()
    const form = await c.req.parseBody()
    const credentials = clientCredentials(c, form)
    if (credentials.clientId) c.set('clientId', credentials.clientId)
    const registered = credentials.clientId ? store.apps.get(credentials.clientId) : undefined
    if (!registered || registered.clientSecret !== credentials.clientSecret) {
      return oauthError(c, 'invalid_client', 'Bad client credentials')
    }
    const grantType = form.grant_type
    let user
    let refreshExpiresAt: number | undefined
    if (grantType === 'authorization_code') {
      const code = typeof form.code === 'string' ? store.authorizationCodes.consume(form.code, now) : undefined
      if (!code || code.usedAt !== null || code.expiresAt <= now || code.clientId !== registered.clientId) {
        return oauthError(c, 'invalid_grant', 'Invalid authorization code')
      }
      if (typeof form.redirect_uri === 'string' && form.redirect_uri !== code.redirectUri) {
        return oauthError(c, 'invalid_grant', 'Invalid redirect_uri')
      }
      user = store.users.get(code.userId)
    } else if (grantType === 'refresh_token') {
      const resolved = resolveToken(
        store,
        typeof form.refresh_token === 'string' ? form.refresh_token : null,
        'refresh',
        now,
      )
      if ('problem' in resolved || resolved.token.clientId !== registered.clientId) {
        return oauthError(c, 'invalid_grant', 'Invalid refresh token')
      }
      // ANAF rotates: the old access AND refresh tokens die immediately.
      store.tokens.revokePair(resolved.token.pairId, 'rotated', now)
      user = resolved.user
      refreshExpiresAt = resolved.token.expiresAt
    } else {
      return oauthError(c, 'unsupported_grant_type', 'Unsupported grant type')
    }
    if (!user) return oauthError(c, 'invalid_grant', 'The SPV user no longer exists')
    const pair = issueTokenPair(store, {
      user,
      clientId: registered.clientId,
      now,
      issuer: publicOrigin(context, c),
      refreshExpiresAt,
    })
    return c.json(
      {
        access_token: pair.accessToken,
        token_type: 'Bearer',
        expires_in: pair.expiresIn,
        refresh_token: pair.refreshToken,
        scope: 'clientappid info issuer role serial',
      },
      200,
      { 'Cache-Control': 'no-store' },
    )
  })

  app.post('/anaf-oauth2/v1/revoke', async (c) => {
    const form = await c.req.parseBody()
    const credentials = clientCredentials(c, form)
    const registered = credentials.clientId ? store.apps.get(credentials.clientId) : undefined
    if (!registered || registered.clientSecret !== credentials.clientSecret) {
      return oauthError(c, 'invalid_client', 'Bad client credentials')
    }
    const token = typeof form.token === 'string' ? store.tokens.get(form.token) : undefined
    if (token && token.clientId === registered.clientId) store.tokens.revokePair(token.pairId, 'revoked', context.now())
    return c.body(null, 200)
  })

  return app
}
