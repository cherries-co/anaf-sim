/**
 * In-process simulator for tests: in-memory SQLite, a controllable clock,
 * local validation (no network), and helpers that speak the ANAF protocol.
 */
import { readFileSync } from 'node:fs'

import { createApp } from '../src/app.ts'
import { parseFileConfig, type RuntimeConfig } from '../src/config.ts'
import { type AnafRelay, createAnafRelay } from '../src/domain/anaf-relay.ts'
import { createProcessor } from '../src/domain/processing.ts'
import { applyFileConfig } from '../src/domain/provisioning.ts'
import { createStore } from '../src/store/store.ts'

export const SELLER_CUI = '12345674'
export const BUYER_CUI = '23456783'
export const REDIRECT_URI = 'http://localhost:3000/api/anaf/oauth/callback'
export const CLIENT_ID = 'erp-test'
export const CLIENT_SECRET = 'erp-test-secret'

export const fixture = (name: string): string => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8')

export const createHarness = (options: { adminPassword?: string; relay?: AnafRelay; relayPerMinute?: number } = {}) => {
  let clock = Date.parse('2026-12-09T10:00:00Z')
  const now = () => clock
  const store = createStore(':memory:')
  const file = parseFileConfig(
    JSON.stringify({
      companies: [{ cui: SELLER_CUI, name: 'Example SRL', city: 'Brașov' }],
      users: [
        { id: 'seller.user', name: 'Ana Vânzătoru', cuis: [SELLER_CUI] },
        { id: 'buyer.user', name: 'Bogdan Cumpărătoru', cuis: [BUYER_CUI] },
        { id: 'nobody', name: 'Fără Drepturi', cuis: [] },
        { id: 'other.user', name: 'Alt Contabil', cuis: ['10000008'] },
      ],
      apps: [{ name: 'ERP test', clientId: CLIENT_ID, clientSecret: CLIENT_SECRET, redirectUris: [REDIRECT_URI] }],
      settings: { validation: 'local', processingDelaySeconds: 5 },
    }),
    'test',
  )
  const config: RuntimeConfig = {
    host: '127.0.0.1',
    port: 0,
    databasePath: ':memory:',
    adminPassword: options.adminPassword ?? null,
    publicUrl: 'http://sim.test',
    anafPublicServicesUrl: 'http://127.0.0.1:9',
    anafRelayPerMinute: 30,
    file,
    fileSource: 'test',
  }
  applyFileConfig(store, file, now())
  const relay =
    options.relay ??
    createAnafRelay({ baseUrl: config.anafPublicServicesUrl, perMinute: options.relayPerMinute ?? 30, now })
  const processor = createProcessor({ store, now, relay })
  const app = createApp({ store, processor, relay, config, now, log: () => {} })

  const request = (path: string, init?: RequestInit) => app.request(`http://sim.test${path}`, init)
  const basic = `Basic ${Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString('base64')}`

  const token = async (body: Record<string, string>) =>
    request('/anaf-oauth2/v1/token', {
      method: 'POST',
      headers: { Authorization: basic, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token_content_type: 'jwt', ...body }).toString(),
    })

  const authorizationCode = async (userId: string): Promise<string> => {
    const query = new URLSearchParams({
      response_type: 'code',
      client_id: CLIENT_ID,
      redirect_uri: REDIRECT_URI,
      token_content_type: 'jwt',
      state: 'xyz',
      identity_id: userId,
    })
    const response = await request(`/anaf-oauth2/v1/authorize?${query}`)
    const location = new URL(response.headers.get('location') ?? '')
    if (location.searchParams.get('state') !== 'xyz') throw new Error('state not echoed')
    return location.searchParams.get('code') ?? ''
  }

  const login = async (userId: string) => {
    const code = await authorizationCode(userId)
    const response = await token({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT_URI })
    return (await response.json()) as { access_token: string; refresh_token: string; expires_in: number }
  }

  const authed = (accessToken: string, path: string, init: RequestInit = {}) =>
    request(path, { ...init, headers: { ...init.headers, Authorization: `Bearer ${accessToken}` } })

  const upload = (accessToken: string, xml: string, query: Record<string, string>, endpoint = 'upload') =>
    authed(accessToken, `/prod/FCTEL/rest/${endpoint}?${new URLSearchParams(query)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: xml,
    })

  const attribute = (xml: string, name: string): string | undefined => new RegExp(`${name}="([^"]*)"`).exec(xml)?.[1]

  return {
    store,
    processor,
    app,
    request,
    token,
    authorizationCode,
    login,
    authed,
    upload,
    attribute,
    advance: (milliseconds: number) => {
      clock += milliseconds
    },
    now,
  }
}
