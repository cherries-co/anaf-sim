/**
 * Regression tests for the issues an independent review found (2026-12-09).
 */
import { describe, expect, it } from 'vitest'

import type { AnafRelay } from '../src/domain/anaf-relay.ts'
import { BUYER_CUI, createHarness, fixture, REDIRECT_URI, SELLER_CUI } from './harness.ts'

const INVOICE = fixture('fact-0042.xml')

const indexOf = (text: string) => /index_incarcare="(\d+)"/.exec(text)?.[1] ?? ''

describe('processing', () => {
  it('accepts only the first of two copies processed in the same batch', async () => {
    const sim = createHarness()
    const seller = (await sim.login('seller.user')).access_token
    const first = indexOf(await (await sim.upload(seller, INVOICE, { standard: 'UBL', cif: SELLER_CUI })).text())
    const second = indexOf(await (await sim.upload(seller, INVOICE, { standard: 'UBL', cif: SELLER_CUI })).text())
    sim.advance(5_000)
    await sim.processor.settleDue()
    expect(sim.store.uploads.get(first)?.status).toBe('ok')
    const duplicate = sim.store.uploads.get(second)
    expect(duplicate?.status).toBe('nok')
    expect(duplicate?.errors[0]).toMatch(new RegExp(`^Factura a mai fost transmisa anterior cu index=${first} `))
  })

  it('rejects an invoice whose seller is not the uploading CIF, and files nothing under that seller', async () => {
    const sim = createHarness()
    sim.store.settings.update({ validation: 'none' })
    const buyer = (await sim.login('buyer.user')).access_token
    const index = indexOf(await (await sim.upload(buyer, INVOICE, { standard: 'UBL', cif: BUYER_CUI })).text())
    sim.advance(5_000)
    await sim.processor.settleDue()
    const upload = sim.store.uploads.get(index)
    expect(upload?.status).toBe('nok')
    expect(upload?.errors).toEqual([
      `[anaf-sim] Upload for cif=${BUYER_CUI}, but the seller in the XML is ${SELLER_CUI}.`,
    ])
    expect(sim.store.messages.forUpload(index).map((message) => [message.cif, message.tip])).toEqual([
      [BUYER_CUI, 'ERORI FACTURA'],
    ])
    const sellerPage = await (await sim.request(`/spv/${sim.store.companies.get(SELLER_CUI)?.shareToken}`)).text()
    expect(sellerPage).not.toContain(index)
  })

  it('drops a verdict for an upload deleted while it was being validated', async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const slowRelay: AnafRelay = {
      post: async () => {
        await gate
        return new Response(JSON.stringify({ stare: 'ok' }), { status: 200 })
      },
      transform: async () => ({ error: 'unused' }),
      failureText: { throttled: '', unreachable: '', 'too-large': '' },
    }
    const sim = createHarness({ relay: slowRelay })
    sim.store.settings.update({ validation: 'anaf' })
    const seller = (await sim.login('seller.user')).access_token
    const index = indexOf(await (await sim.upload(seller, INVOICE, { standard: 'UBL', cif: SELLER_CUI })).text())
    sim.advance(5_000)
    const settling = sim.processor.settleDue()
    await sim.request('/api/admin/reset', { method: 'POST' })
    release()
    await settling
    expect(sim.store.uploads.get(index)).toBeUndefined()
    expect(sim.store.messages.forUpload(index)).toEqual([])
    expect(sim.store.companies.get(BUYER_CUI)).toBeUndefined()
  })
})

describe('reset', () => {
  it('keeps the numbering and the config companies with their SPV links', async () => {
    const sim = createHarness()
    const link = sim.store.companies.get(SELLER_CUI)?.shareToken
    let seller = (await sim.login('seller.user')).access_token
    const before = indexOf(await (await sim.upload(seller, INVOICE, { standard: 'UBL', cif: SELLER_CUI })).text())
    sim.advance(5_000)
    await sim.processor.settleDue()
    expect(sim.store.companies.get(BUYER_CUI)).toBeDefined()

    await sim.request('/api/admin/reset', { method: 'POST' })

    expect(sim.store.companies.get(SELLER_CUI)?.shareToken).toBe(link)
    expect(sim.store.companies.get(BUYER_CUI)).toBeUndefined()
    seller = (await sim.login('seller.user')).access_token
    const after = indexOf(await (await sim.upload(seller, INVOICE, { standard: 'UBL', cif: SELLER_CUI })).text())
    expect(BigInt(after)).toBeGreaterThan(BigInt(before))
  })
})

describe('downloads', () => {
  it('serves invoices numbered with Romanian letters', async () => {
    const sim = createHarness()
    const seller = (await sim.login('seller.user')).access_token
    const xml = INVOICE.replace('<cbc:ID>FACT-0042</cbc:ID>', '<cbc:ID>FĂ "0042"</cbc:ID>')
    const index = indexOf(await (await sim.upload(seller, xml, { standard: 'UBL', cif: SELLER_CUI })).text())
    sim.advance(5_000)
    await sim.processor.settleDue()
    const response = await sim.request(`/invoices/${index}/xml`)
    expect(response.status).toBe(200)
    expect(response.headers.get('content-disposition')).toBe(
      `attachment; filename="F___0042_.xml"; filename*=UTF-8''F%C4%82%20%220042%22.xml`,
    )
  })
})

describe('buyer messages (RASP)', () => {
  const raspFor = (index: string) =>
    `<header xmlns="mfp:anaf:dgti:spv:reqMesaj:v1" index_incarcare="${index}" message="Am primit marfa"/>`

  it("reach the seller, whose SPV page can open them; only the invoice's buyer may send one", async () => {
    const sim = createHarness()
    const seller = (await sim.login('seller.user')).access_token
    const invoice = indexOf(await (await sim.upload(seller, INVOICE, { standard: 'UBL', cif: SELLER_CUI })).text())
    sim.advance(5_000)
    await sim.processor.settleDue()

    const buyer = (await sim.login('buyer.user')).access_token
    const reply = indexOf(
      await (await sim.upload(buyer, raspFor(invoice), { standard: 'RASP', cif: BUYER_CUI })).text(),
    )
    const other = (await sim.login('other.user')).access_token
    const intruder = indexOf(
      await (await sim.upload(other, raspFor(invoice), { standard: 'RASP', cif: '10000008' })).text(),
    )
    sim.advance(5_000)
    await sim.processor.settleDue()

    expect(sim.store.uploads.get(reply)?.status).toBe('ok')
    expect(sim.store.uploads.get(intruder)?.status).toBe('nok')
    expect(sim.store.messages.forUpload(intruder).map((message) => message.cif)).toEqual(['10000008'])

    const token = sim.store.companies.get(SELLER_CUI)?.shareToken
    const page = await (await sim.request(`/spv/${token}`)).text()
    expect(page).toContain('Mesaj cumpărător primit')
    expect((await sim.request(`/spv/${token}/facturi/${reply}`)).status).toBe(200)
    expect((await sim.request(`/spv/${token}/facturi/${reply}/zip`)).status).toBe(200)
  })
})

describe('public deployment hardening', () => {
  it('neither reads nor stores the body of an unauthenticated upload, and caps body size', async () => {
    const sim = createHarness()
    const response = await sim.upload('bogus', INVOICE, { standard: 'UBL', cif: SELLER_CUI })
    expect(response.status).toBe(401)
    const [entry] = sim.store.apiLog.list({ path: '/upload' })
    expect(sim.store.apiLog.get(entry?.id ?? 0)?.requestBody).toBe('[not stored: the request had no valid token]')

    const huge = await sim.request(`/prod/FCTEL/rest/upload?standard=UBL&cif=${SELLER_CUI}`, {
      method: 'POST',
      headers: { 'Content-Length': String(13 * 1024 * 1024) },
      body: new Uint8Array(13 * 1024 * 1024),
    })
    expect(huge.status).toBe(413)
  })

  it('budgets the calls relayed to ANAF', async () => {
    const sim = createHarness({ relayPerMinute: 1 })
    const transform = () => sim.request('/prod/FCTEL/rest/transformare/FACT1', { method: 'POST', body: INVOICE })
    expect((await transform()).status).toBe(502)
    expect((await transform()).status).toBe(429)
    // validare still answers, from the local checks.
    const validation = await sim.request('/prod/FCTEL/rest/validare/FACT1', { method: 'POST', body: INVOICE })
    expect(JSON.parse(await validation.text())).toMatchObject({ stare: 'ok' })
  })

  it('never redirects off-site after login', async () => {
    const sim = createHarness({ adminPassword: 'secret' })
    for (const next of ['/\\evil.example', '//evil.example', '/\t/evil.example', 'https://evil.example/']) {
      const response = await sim.request('/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ password: 'secret', next }).toString(),
      })
      expect(response.headers.get('location')).toBe('/')
    }
  })

  it('refuses cross-site writes to the console', async () => {
    const sim = createHarness()
    const fromEvil = await sim.request('/reset', { method: 'POST', headers: { Origin: 'https://evil.example' } })
    expect(fromEvil.status).toBe(403)
    const crossSite = await sim.request('/reset', { method: 'POST', headers: { 'Sec-Fetch-Site': 'cross-site' } })
    expect(crossSite.status).toBe(403)
    const sameSite = await sim.request('/reset', { method: 'POST', headers: { Origin: 'http://sim.test' } })
    expect(sameSite.status).toBe(302)
  })

  it('revokes the console session on sign-out and throttles password guessing', async () => {
    const sim = createHarness({ adminPassword: 'secret' })
    const login = (password: string) =>
      sim.request('/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ password }).toString(),
      })
    const cookie = (await login('secret')).headers.get('set-cookie')?.split(';')[0] ?? ''
    expect((await sim.request('/settings', { headers: { Cookie: cookie } })).status).toBe(200)
    await sim.request('/logout', { headers: { Cookie: cookie } })
    expect((await sim.request('/settings', { headers: { Cookie: cookie } })).status).toBe(302)

    for (let attempt = 0; attempt < 10; attempt += 1) expect((await login('wrong')).status).toBe(401)
    expect((await login('secret')).status).toBe(429)
  })
})

describe('tokens', () => {
  it('keeps the refresh deadline fixed at the certificate login', async () => {
    const sim = createHarness()
    const first = await sim.login('seller.user')
    const deadline = sim.store.tokens.get(first.refresh_token)?.expiresAt
    sim.advance(200 * 86_400_000)
    const rotated = (await (
      await sim.token({ grant_type: 'refresh_token', refresh_token: first.refresh_token })
    ).json()) as {
      refresh_token: string
    }
    expect(sim.store.tokens.get(rotated.refresh_token)?.expiresAt).toBe(deadline)
    sim.advance(166 * 86_400_000)
    const expired = await sim.token({ grant_type: 'refresh_token', refresh_token: rotated.refresh_token })
    expect(await expired.json()).toMatchObject({ error: 'invalid_grant' })
  })

  it('accepts a client secret containing "%" in HTTP Basic', async () => {
    const sim = createHarness()
    sim.store.apps.upsert(
      { name: 'percent', clientId: 'percent', clientSecret: 'a%zz', redirectUris: [REDIRECT_URI], source: 'console' },
      sim.now(),
    )
    const response = await sim.request('/anaf-oauth2/v1/token', {
      method: 'POST',
      headers: {
        Authorization: `Basic ${Buffer.from('percent:a%zz').toString('base64')}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: 'grant_type=authorization_code&code=nope',
    })
    expect(await response.json()).toMatchObject({ error: 'invalid_grant' })
  })
})

describe('small things', () => {
  it('answers a malformed VAT lookup with 400', async () => {
    const sim = createHarness()
    const response = await sim.request('/PlatitorTvaRest/api/v9/ws/tva', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '[null]',
    })
    expect(response.status).toBe(400)
  })

  it('spends armed faults only on calls that would otherwise succeed', async () => {
    const sim = createHarness()
    const seller = (await sim.login('seller.user')).access_token
    const armed = () => sim.store.faults.list().map((fault) => fault.kind)

    sim.store.faults.arm('token-rejected', sim.now())
    await sim.authed('bogus', `/prod/FCTEL/rest/listaMesajeFactura?zile=1&cif=${SELLER_CUI}`)
    expect(armed()).toEqual(['token-rejected'])
    expect((await sim.authed(seller, `/prod/FCTEL/rest/listaMesajeFactura?zile=1&cif=${SELLER_CUI}`)).status).toBe(401)
    expect(armed()).toEqual([])

    sim.store.faults.arm('upload-rejected', sim.now())
    await sim.upload(seller, '<Invoice><broken></Invoice>', { standard: 'UBL', cif: SELLER_CUI })
    expect(armed()).toEqual(['upload-rejected'])
  })
})
