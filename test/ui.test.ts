import { describe, expect, it } from 'vitest'

import { BUYER_CUI, createHarness, fixture, SELLER_CUI } from './harness.ts'

const sendAndProcess = async (sim: ReturnType<typeof createHarness>) => {
  const seller = (await sim.login('seller.user')).access_token
  const response = await sim.upload(seller, fixture('fact-0042.xml'), { standard: 'UBL', cif: SELLER_CUI })
  const index = sim.attribute(await response.text(), 'index_incarcare') ?? ''
  sim.advance(5_000)
  // stareMesaj settles due uploads (and needs no console password).
  await sim.authed(seller, `/prod/FCTEL/rest/stareMesaj?id_incarcare=${index}`)
  return index
}

describe('console', () => {
  it('lists the invoice and renders it from the XML', async () => {
    const sim = createHarness()
    const index = await sendAndProcess(sim)
    const list = await (await sim.request('/')).text()
    expect(list).toContain('FACT-0042')
    expect(list).toContain('Metalica &amp; Co')
    const detail = await (await sim.request(`/invoices/${index}`)).text()
    expect(detail).toContain('Zincare termică țevi 60x40')
    expect(detail).toContain('6,056.29 RON')
    expect(detail).toContain('FACTURA PRIMITA')
    expect(detail).toContain(`/prod/FCTEL/rest/upload?standard=UBL`)
  })

  it('is password-protected when a password is set, while the ANAF API is not', async () => {
    const sim = createHarness({ adminPassword: 'secret' })
    const redirect = await sim.request('/companies')
    expect(redirect.status).toBe(302)
    expect(redirect.headers.get('location')).toBe('/login?next=%2Fcompanies')
    expect((await sim.request('/api/admin/state')).status).toBe(401)
    const basic = `Basic ${Buffer.from('admin:secret').toString('base64')}`
    expect((await sim.request('/api/admin/state', { headers: { Authorization: basic } })).status).toBe(200)
    expect((await sim.login('seller.user')).access_token).toBeTruthy()
    const login = await sim.request('/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'password=secret&next=%2Fcompanies',
    })
    expect(login.headers.get('location')).toBe('/companies')
    const cookie = login.headers.get('set-cookie')?.split(';')[0] ?? ''
    expect((await sim.request('/companies', { headers: { Cookie: cookie } })).status).toBe(200)
  })
})

describe('SPV link', () => {
  it("shows a company its sent and received invoices, and nothing else's", async () => {
    const sim = createHarness({ adminPassword: 'secret' })
    const index = await sendAndProcess(sim)
    const buyer = sim.store.companies.get(BUYER_CUI)
    const seller = sim.store.companies.get(SELLER_CUI)
    if (!buyer || !seller) throw new Error('companies missing')

    const buyerPage = await (await sim.request(`/spv/${buyer.shareToken}`)).text()
    expect(buyerPage).toContain('Facturi primite')
    expect(buyerPage).toContain('FACT-0042')
    expect(buyerPage).toContain('Factură primită')

    const invoice = await (await sim.request(`/spv/${buyer.shareToken}/facturi/${index}`)).text()
    expect(invoice).toContain('Cumpărător')
    expect(invoice).toContain('6.056,29 RON')

    const sellerPage = await (await sim.request(`/spv/${seller.shareToken}`)).text()
    expect(sellerPage).toContain('Facturi transmise')

    sim.store.companies.regenerateShareToken(BUYER_CUI)
    expect((await sim.request(`/spv/${buyer.shareToken}`)).status).toBe(404)
  })

  it('hides invoices that do not involve the company', async () => {
    const sim = createHarness()
    const index = await sendAndProcess(sim)
    sim.store.companies.upsert(
      {
        cui: '10000008',
        name: 'Alta SRL',
        vatPayer: true,
        registrationNumber: null,
        address: null,
        city: null,
        county: null,
        postalCode: null,
        country: 'RO',
        iban: null,
        source: 'console',
      },
      sim.now(),
    )
    const other = sim.store.companies.get('10000008')
    expect((await sim.request(`/spv/${other?.shareToken}/facturi/${index}`)).status).toBe(404)
  })
})
