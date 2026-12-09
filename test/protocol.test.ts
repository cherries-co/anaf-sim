import { createHash } from 'node:crypto'

import { unzipSync } from 'fflate'
import { describe, expect, it } from 'vitest'

import { hasValidCuiChecksum, normalizeCui } from '../src/domain/cui.ts'
import { BUYER_CUI, createHarness, fixture, REDIRECT_URI, SELLER_CUI } from './harness.ts'

const INVOICE = fixture('fact-0042.xml')
const OTHER_INVOICE = fixture('fact-0043.xml')

interface ListedMessage {
  data_creare: string
  cif: string
  id_solicitare: string
  detalii: string
  tip: string
  id: string
}

describe('CUI helpers', () => {
  it('validates the control digit and strips the RO prefix', () => {
    expect(['12345674', '10000008', '23456783'].every(hasValidCuiChecksum)).toBe(true)
    expect(hasValidCuiChecksum('12345675')).toBe(false)
    expect(normalizeCui(' RO 12345674 ')).toBe('12345674')
    expect(normalizeCui('2900101123456')).toBeNull()
  })
})

describe('OAuth', () => {
  it('runs the code flow and returns ANAF-shaped tokens', async () => {
    const sim = createHarness()
    const pair = await sim.login('seller.user')
    expect(pair.access_token.split('.')).toHaveLength(3)
    expect(pair.refresh_token).toBeTruthy()
    expect(pair.expires_in).toBe(90 * 24 * 60 * 60)
  })

  it('rotates on refresh and kills the old pair immediately', async () => {
    const sim = createHarness()
    const first = await sim.login('seller.user')
    const refreshed = (await (
      await sim.token({ grant_type: 'refresh_token', refresh_token: first.refresh_token })
    ).json()) as {
      access_token: string
    }
    expect(refreshed.access_token).not.toBe(first.access_token)
    const list = `/prod/FCTEL/rest/listaMesajeFactura?zile=1&cif=${SELLER_CUI}`
    expect((await sim.authed(first.access_token, list)).status).toBe(401)
    expect((await sim.authed(refreshed.access_token, list)).status).toBe(200)
    const reuse = await sim.token({ grant_type: 'refresh_token', refresh_token: first.refresh_token })
    expect(reuse.status).toBe(400)
    expect(await reuse.json()).toMatchObject({ error: 'invalid_grant' })
  })

  it('accepts a code once, and only from its client', async () => {
    const sim = createHarness()
    const code = await sim.authorizationCode('seller.user')
    expect((await sim.token({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT_URI })).status).toBe(200)
    expect((await sim.token({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT_URI })).status).toBe(400)
    const wrongSecret = await sim.request('/anaf-oauth2/v1/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        client_id: 'erp-test',
        client_secret: 'nope',
      }),
    })
    expect(await wrongSecret.json()).toMatchObject({ error: 'invalid_client' })
  })

  it('refuses unregistered redirect URIs without redirecting', async () => {
    const sim = createHarness()
    const response = await sim.request(
      `/anaf-oauth2/v1/authorize?response_type=code&client_id=erp-test&redirect_uri=${encodeURIComponent('https://evil.test/cb')}`,
    )
    expect(response.status).toBe(400)
    expect(response.headers.get('location')).toBeNull()
  })

  it('shows the certificate picker with the configured users', async () => {
    const sim = createHarness()
    const response = await sim.request(
      `/anaf-oauth2/v1/authorize?response_type=code&client_id=erp-test&redirect_uri=${encodeURIComponent(REDIRECT_URI)}`,
    )
    const page = await response.text()
    expect(page).toContain('Ana Vânzătoru')
    expect(page).toContain(`RO${SELLER_CUI}`)
  })
})

describe('upload', () => {
  it('answers ANAF synchronous rejections verbatim', async () => {
    const sim = createHarness()
    const { access_token: token } = await sim.login('seller.user')
    const reject = async (query: Record<string, string>, body = INVOICE) => {
      const text = await (await sim.upload(token, body, query)).text()
      expect(sim.attribute(text, 'ExecutionStatus')).toBe('1')
      return /errorMessage="([^"]*)"/.exec(text)?.[1]
    }
    expect(await reject({ standard: 'XYZ', cif: SELLER_CUI })).toBe(
      'Valorile acceptate pentru parametrul standard sunt UBL, CN, CII sau RASP',
    )
    expect(await reject({ standard: 'UBL', cif: '123a' })).toBe('CIF introdus= 123a nu este un numar')
    expect(await reject({ standard: 'UBL', cif: BUYER_CUI })).toBe(`Nu aveti drept in SPV pentru CIF=${BUYER_CUI}`)
    expect(await reject({ standard: 'UBL', cif: SELLER_CUI, extern: 'NU' })).toBe(
      'Daca parametrul extern trebuie completat, valoarea acceptata este DA',
    )
    expect(await reject({ standard: 'CN', cif: SELLER_CUI })).toMatch(
      /^Fisierul transmis nu este valid\. org\.xml\.sax\.SAXParseException; .*Cannot find the declaration of element 'Invoice'\. $/,
    )
    expect(await reject({ standard: 'UBL', cif: SELLER_CUI }, '<Invoice><unclosed></Invoice>')).toMatch(
      /^Fisierul transmis nu este valid\. org\.xml\.sax\.SAXParseException; lineNumber: \d+; columnNumber: \d+; /,
    )
    const nobody = (await sim.login('nobody')).access_token
    const text = await (await sim.upload(nobody, INVOICE, { standard: 'UBL', cif: SELLER_CUI })).text()
    expect(text).toContain('Nu exista niciun CIF pentru care sa aveti drept in SPV')
  })

  it('answers missing parameters with Spring-style HTTP 400', async () => {
    const sim = createHarness()
    const { access_token: token } = await sim.login('seller.user')
    const response = await sim.upload(token, INVOICE, { standard: 'UBL' })
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ status: 400, message: 'Parametrii standard si cif sunt obligatorii' })
  })

  it('requires a valid Bearer token, answering the configured status', async () => {
    const sim = createHarness()
    expect((await sim.upload('bogus', INVOICE, { standard: 'UBL', cif: SELLER_CUI })).status).toBe(401)
    sim.store.settings.update({ tokenErrorStatus: 403 })
    expect((await sim.upload('bogus', INVOICE, { standard: 'UBL', cif: SELLER_CUI })).status).toBe(403)
  })
})

describe('an accepted B2B invoice', () => {
  const send = async () => {
    const sim = createHarness()
    const seller = (await sim.login('seller.user')).access_token
    const buyer = (await sim.login('buyer.user')).access_token
    const uploaded = await (await sim.upload(seller, INVOICE, { standard: 'UBL', cif: SELLER_CUI })).text()
    expect(sim.attribute(uploaded, 'ExecutionStatus')).toBe('0')
    expect(sim.attribute(uploaded, 'dateResponse')).toBe('202612091200')
    const index = sim.attribute(uploaded, 'index_incarcare') ?? ''
    return { sim, seller, buyer, index }
  }

  it('stays "in prelucrare" until the delay passes, then is ok with a download id', async () => {
    const { sim, seller, index } = await send()
    const status = async () => (await sim.authed(seller, `/prod/FCTEL/rest/stareMesaj?id_incarcare=${index}`)).text()
    expect(sim.attribute(await status(), 'stare')).toBe('in prelucrare')
    sim.advance(5_000)
    const final = await status()
    expect(sim.attribute(final, 'stare')).toBe('ok')
    expect(sim.attribute(final, 'id_descarcare')).toMatch(/^\d{10}$/)
  })

  it('lists FACTURA TRIMISA for the seller and FACTURA PRIMITA (own id) for the buyer', async () => {
    const { sim, seller, buyer, index } = await send()
    sim.advance(5_000)
    const status = await (await sim.authed(seller, `/prod/FCTEL/rest/stareMesaj?id_incarcare=${index}`)).text()
    const downloadId = sim.attribute(status, 'id_descarcare')

    const sellerList = (await (
      await sim.authed(seller, `/prod/FCTEL/rest/listaMesajeFactura?zile=1&cif=${SELLER_CUI}`)
    ).json()) as {
      mesaje: ListedMessage[]
      cui: string
      titlu: string
    }
    const detalii = `Factura cu id_incarcare=${index} emisa de cif_emitent=${SELLER_CUI} pentru cif_beneficiar=${BUYER_CUI}`
    expect(sellerList.mesaje).toEqual([
      {
        data_creare: '202612091200',
        cif: SELLER_CUI,
        id_solicitare: index,
        detalii,
        tip: 'FACTURA TRIMISA',
        id: downloadId,
      },
    ])
    expect(sellerList.cui).toBe(SELLER_CUI)
    expect(sellerList.titlu).toBe('Lista Mesaje disponibile din ultimele 1 zile')

    const buyerList = (await (
      await sim.authed(buyer, `/prod/FCTEL/rest/listaMesajeFactura?zile=1&cif=${BUYER_CUI}&filtru=P`)
    ).json()) as {
      mesaje: ListedMessage[]
    }
    expect(buyerList.mesaje).toHaveLength(1)
    expect(buyerList.mesaje[0]).toMatchObject({ tip: 'FACTURA PRIMITA', cif: BUYER_CUI, id_solicitare: index, detalii })
    expect(buyerList.mesaje[0]?.id).not.toBe(downloadId)

    const empty = await (
      await sim.authed(seller, `/prod/FCTEL/rest/listaMesajeFactura?zile=1&cif=${SELLER_CUI}&filtru=P`)
    ).json()
    expect(empty).toEqual({ eroare: 'Nu exista mesaje in ultimele 1 zile', titlu: 'Lista Mesaje' })
    const foreign = await (
      await sim.authed(seller, `/prod/FCTEL/rest/listaMesajeFactura?zile=1&cif=${BUYER_CUI}`)
    ).json()
    expect(foreign).toEqual({ eroare: `Nu aveti drept in SPV pentru CIF=${BUYER_CUI}`, titlu: 'Lista Mesaje' })
  })

  it('serves the uploaded bytes verbatim in an ANAF-shaped ZIP, to both parties', async () => {
    const { sim, seller, buyer, index } = await send()
    sim.advance(5_000)
    const status = await (await sim.authed(seller, `/prod/FCTEL/rest/stareMesaj?id_incarcare=${index}`)).text()
    const sellerZip = await sim.authed(
      seller,
      `/prod/FCTEL/rest/descarcare?id=${sim.attribute(status, 'id_descarcare')}`,
    )
    expect(sellerZip.headers.get('content-type')).toContain('zip')
    const bytes = new Uint8Array(await sellerZip.arrayBuffer())
    const entries = unzipSync(bytes)
    expect(Object.keys(entries)).toEqual([`semnatura_${index}.xml`, `${index}.xml`])
    const invoiceBytes = entries[`${index}.xml`] as Uint8Array
    expect(new TextDecoder().decode(invoiceBytes)).toBe(INVOICE)
    const signature = new TextDecoder().decode(entries[`semnatura_${index}.xml`])
    expect(signature).toContain(
      `<DigestValue>${createHash('sha256').update(invoiceBytes).digest('base64')}</DigestValue>`,
    )

    const buyerList = (await (
      await sim.authed(buyer, `/prod/FCTEL/rest/listaMesajeFactura?zile=1&cif=${BUYER_CUI}`)
    ).json()) as {
      mesaje: ListedMessage[]
    }
    const buyerZip = await sim.authed(buyer, `/prod/FCTEL/rest/descarcare?id=${buyerList.mesaje[0]?.id}`)
    expect(new Uint8Array(await buyerZip.arrayBuffer())).toEqual(bytes)

    const denied = await (
      await sim.authed(buyer, `/prod/FCTEL/rest/descarcare?id=${sim.attribute(status, 'id_descarcare')}`)
    ).json()
    expect(denied).toEqual({ eroare: 'Nu aveti dreptul sa descarcati acesta factura', titlu: 'Descarcare mesaj' })
  })

  it('records the buyer as a company, from the XML', async () => {
    const { sim } = await send()
    sim.advance(5_000)
    await sim.request('/api/admin/process', { method: 'POST' })
    const buyer = sim.store.companies.get(BUYER_CUI)
    expect(buyer).toMatchObject({
      name: 'Metalica & Co "Construct" SRL',
      city: 'Cluj-Napoca',
      vatPayer: true,
      source: 'invoice',
    })
    expect(sim.store.companies.get(SELLER_CUI)?.source).toBe('config')
  })

  it('pages messages with listaMesajePaginatieFactura', async () => {
    const { sim, seller } = await send()
    await sim.upload(seller, OTHER_INVOICE, { standard: 'UBL', cif: SELLER_CUI })
    sim.advance(60_000)
    const end = sim.now()
    const start = end - 3_600_000
    const page = (await (
      await sim.authed(
        seller,
        `/prod/FCTEL/rest/listaMesajePaginatieFactura?startTime=${start}&endTime=${end}&cif=${SELLER_CUI}&pagina=1`,
      )
    ).json()) as Record<string, unknown>
    expect(page).toMatchObject({
      numar_inregistrari_in_pagina: 2,
      numar_total_inregistrari_per_pagina: 500,
      numar_total_inregistrari: 2,
      numar_total_pagini: 1,
      index_pagina_curenta: 1,
    })
    const tooOld = (await (
      await sim.authed(
        seller,
        `/prod/FCTEL/rest/listaMesajePaginatieFactura?startTime=${end - 61 * 86_400_000}&endTime=${end}&cif=${SELLER_CUI}&pagina=1`,
      )
    ).json()) as { eroare: string }
    expect(tooOld.eroare).toMatch(/^startTime = .* nu poate fi mai vechi de 60 de zile fata de momentul requestului = /)
  })
})

describe('a rejected invoice', () => {
  it('rejects a duplicate as ANAF does, with ERORI FACTURA and the error XML', async () => {
    const sim = createHarness()
    const seller = (await sim.login('seller.user')).access_token
    const first = sim.attribute(
      await (await sim.upload(seller, INVOICE, { standard: 'UBL', cif: SELLER_CUI })).text(),
      'index_incarcare',
    )
    sim.advance(5_000)
    await sim.request('/api/admin/process', { method: 'POST' })
    const second =
      sim.attribute(
        await (await sim.upload(seller, INVOICE, { standard: 'UBL', cif: SELLER_CUI })).text(),
        'index_incarcare',
      ) ?? ''
    sim.advance(5_000)
    const status = await (await sim.authed(seller, `/prod/FCTEL/rest/stareMesaj?id_incarcare=${second}`)).text()
    expect(sim.attribute(status, 'stare')).toBe('nok')

    const list = (await (
      await sim.authed(seller, `/prod/FCTEL/rest/listaMesajeFactura?zile=1&cif=${SELLER_CUI}&filtru=E`)
    ).json()) as {
      mesaje: ListedMessage[]
    }
    expect(list.mesaje).toEqual([
      expect.objectContaining({
        tip: 'ERORI FACTURA',
        id: sim.attribute(status, 'id_descarcare'),
        detalii: `Erori de validare identificate la factura transmisa cu id_incarcare=${second}`,
      }),
    ])
    const zip = unzipSync(
      new Uint8Array(
        await (
          await sim.authed(seller, `/prod/FCTEL/rest/descarcare?id=${sim.attribute(status, 'id_descarcare')}`)
        ).arrayBuffer(),
      ),
    )
    const errorXml = new TextDecoder().decode(zip[`${second}.xml`])
    expect(errorXml).toContain(
      `<header xmlns="mfp:anaf:dgti:efactura:mesajEroriFactuta:v1" Index_incarcare="${second}" Cif_emitent="${SELLER_CUI}">`,
    )
    expect(errorXml).toContain(
      `<Error errorMessage="Factura a mai fost transmisa anterior cu index=${first} si data incarcare=2026-12-09"/>`,
    )
  })

  it('reports local validation failures', async () => {
    const sim = createHarness()
    const seller = (await sim.login('seller.user')).access_token
    const broken = INVOICE.replace('<cbc:ID>FACT-0042</cbc:ID>', '')
    const index = sim.attribute(
      await (await sim.upload(seller, broken, { standard: 'UBL', cif: SELLER_CUI })).text(),
      'index_incarcare',
    )
    sim.advance(5_000)
    await sim.request('/api/admin/process', { method: 'POST' })
    expect(sim.store.uploads.get(index ?? '')?.errors).toContain('[anaf-sim] Missing invoice number (BT-1).')
  })
})

describe('faults', () => {
  it('fire once each', async () => {
    const sim = createHarness()
    const seller = (await sim.login('seller.user')).access_token
    const arm = (kind: string) =>
      sim.request('/api/admin/faults', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind }),
      })

    await arm('token-rejected')
    const list = `/prod/FCTEL/rest/listaMesajeFactura?zile=1&cif=${SELLER_CUI}`
    expect((await sim.authed(seller, list)).status).toBe(401)
    expect((await sim.authed(seller, list)).status).toBe(200)

    await arm('xml-errors')
    const index = sim.attribute(
      await (await sim.upload(seller, INVOICE, { standard: 'UBL', cif: SELLER_CUI })).text(),
      'index_incarcare',
    )
    sim.advance(5_000)
    const status = await (await sim.authed(seller, `/prod/FCTEL/rest/stareMesaj?id_incarcare=${index}`)).text()
    expect(sim.attribute(status, 'stare')).toBe('XML cu erori nepreluat de sistem')
    expect(sim.attribute(status, 'id_descarcare')).toBeUndefined()

    await arm('stuck')
    const stuck = sim.attribute(
      await (await sim.upload(seller, OTHER_INVOICE, { standard: 'UBL', cif: SELLER_CUI })).text(),
      'index_incarcare',
    )
    sim.advance(60_000)
    const held = await (await sim.authed(seller, `/prod/FCTEL/rest/stareMesaj?id_incarcare=${stuck}`)).text()
    expect(sim.attribute(held, 'stare')).toBe('in prelucrare')
    await sim.request('/api/admin/faults', { method: 'DELETE' })
    const released = await (await sim.authed(seller, `/prod/FCTEL/rest/stareMesaj?id_incarcare=${stuck}`)).text()
    expect(sim.attribute(released, 'stare')).toBe('ok')
  })

  it('upload-lost-response keeps the upload but loses the answer carrying its index', async () => {
    const sim = createHarness()
    const seller = (await sim.login('seller.user')).access_token
    await sim.request('/api/admin/faults', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'upload-lost-response' }),
    })

    const lost = await sim.upload(seller, INVOICE, { standard: 'UBL', cif: SELLER_CUI })
    expect(lost.status).toBe(502)
    expect(await lost.text()).not.toContain('index_incarcare')

    sim.advance(5_000)
    const list = (await (
      await sim.authed(seller, `/prod/FCTEL/rest/listaMesajeFactura?zile=1&cif=${SELLER_CUI}&filtru=T`)
    ).json()) as { mesaje: { id: string; id_solicitare: string; tip: string }[] }
    expect(list.mesaje).toHaveLength(1)
    const [sent] = list.mesaje
    expect(sent?.tip).toBe('FACTURA TRIMISA')
    expect(sim.store.uploads.get(sent?.id_solicitare ?? '')?.status).toBe('ok')

    const zip = await sim.authed(seller, `/prod/FCTEL/rest/descarcare?id=${sent?.id}`)
    const entries = unzipSync(new Uint8Array(await zip.arrayBuffer()))
    expect(new TextDecoder().decode(entries[`${sent?.id_solicitare}.xml`])).toBe(INVOICE)

    // One-shot: the next upload answers normally.
    const next = await sim.upload(seller, OTHER_INVOICE, { standard: 'UBL', cif: SELLER_CUI })
    expect(sim.attribute(await next.text(), 'index_incarcare')).toMatch(/^\d{10}$/)
  })
})

describe('VAT lookup', () => {
  it('finds known companies and answers 404 when none is known', async () => {
    const sim = createHarness()
    const lookup = (cui: number) =>
      sim.request('/PlatitorTvaRest/api/v9/ws/tva', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify([{ cui, data: '2026-12-09' }]),
      })
    const found = (await (await lookup(Number(SELLER_CUI))).json()) as {
      found: { date_generale: { denumire: string } }[]
    }
    expect(found.found[0]?.date_generale.denumire).toBe('Example SRL')
    const missing = await lookup(99999999)
    expect(missing.status).toBe(404)
    expect(await missing.json()).toMatchObject({ found: [], notFound: [99999999] })
  })
})
