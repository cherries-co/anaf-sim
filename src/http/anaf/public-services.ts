/**
 * ANAF's public (no-auth) services on webservicesp.anaf.ro:
 *  - the v9 VAT-registry lookup, answered from the simulator's companies;
 *  - `validare` and `transformare`, passed through to the real ANAF services
 *    (validare falls back to the simulator's local checks when ANAF is unreachable).
 */
import { randomUUID } from 'node:crypto'

import { type Context, Hono } from 'hono'

import { parseInvoiceDocument } from '../../domain/invoice.ts'
import { validateLocally } from '../../domain/validation.ts'
import type { Company } from '../../store/store.ts'
import type { AppContext, AppEnv } from '../context.ts'

const vatRecord = (company: Company, date: string) => ({
  date_generale: {
    cui: Number(company.cui),
    data: date,
    denumire: company.name,
    adresa: [company.address, company.city, company.county].filter(Boolean).join(', '),
    nrRegCom: company.registrationNumber ?? '',
    telefon: '',
    fax: '',
    codPostal: company.postalCode ?? '',
    act: '',
    stare_inregistrare: 'INREGISTRAT din data 01.01.2020',
    data_inregistrare: '2020-01-01',
    cod_CAEN: '',
    iban: company.iban ?? '',
    statusRO_e_Factura: true,
    organFiscalCompetent: '',
    forma_de_proprietate: '',
    forma_organizare: '',
    forma_juridica: '',
  },
  inregistrare_scop_Tva: {
    scpTVA: company.vatPayer,
    perioade_TVA: company.vatPayer
      ? [{ data_inceput_ScpTVA: '2020-01-01', data_sfarsit_ScpTVA: '', data_anul_imp_ScpTVA: '', mesaj_ScpTVA: '' }]
      : [],
  },
  inregistrare_RTVAI: {
    dataInceputTvaInc: '',
    dataSfarsitTvaInc: '',
    dataActualizareTvaInc: '',
    dataPublicareTvaInc: '',
    tipActTvaInc: '',
    statusTvaIncasare: false,
  },
  stare_inactiv: { dataInactivare: '', dataReactivare: '', dataPublicare: '', dataRadiere: '', statusInactivi: false },
  inregistrare_SplitTVA: { dataInceputSplitTVA: '', dataAnulareSplitTVA: '', statusSplitTVA: false },
  adresa_sediu_social: {
    sdenumire_Strada: company.address ?? '',
    snumar_Strada: '',
    sdenumire_Localitate: company.city ?? '',
    scod_Localitate: '',
    sdenumire_Judet: company.county ?? '',
    scod_Judet: '',
    scod_JudetAuto: '',
    stara: company.country,
    sdetalii_Adresa: '',
    scod_Postal: company.postalCode ?? '',
  },
  adresa_domiciliu_fiscal: {
    ddenumire_Strada: company.address ?? '',
    dnumar_Strada: '',
    ddenumire_Localitate: company.city ?? '',
    dcod_Localitate: '',
    ddenumire_Judet: company.county ?? '',
    dcod_Judet: '',
    dcod_JudetAuto: '',
    dtara: company.country,
    ddetalii_Adresa: '',
    dcod_Postal: company.postalCode ?? '',
  },
})

export const publicServiceRoutes = (context: AppContext) => {
  const { store, relay } = context
  const app = new Hono<AppEnv>()

  const vatLookup = async (c: Context<AppEnv>) => {
    let body: unknown
    try {
      body = await c.req.json()
    } catch {
      return c.json({ cod: 400, message: 'Request invalid' }, 400)
    }
    const valid =
      Array.isArray(body) &&
      body.length > 0 &&
      body.every((entry) => entry !== null && typeof entry === 'object' && 'cui' in entry)
    if (!valid) return c.json({ cod: 400, message: 'Request invalid' }, 400)
    const entries = body as { cui?: unknown; data?: unknown }[]
    if (entries.length > 100) return c.json({ cod: 400, message: 'Numarul maxim de CUI-uri este 100' }, 400)
    const found = []
    const notFound = []
    for (const entry of entries) {
      const cui = String(entry.cui ?? '')
      const company = /^\d+$/.test(cui) ? store.companies.get(String(Number(cui))) : undefined
      if (company) found.push(vatRecord(company, typeof entry.data === 'string' ? entry.data : ''))
      else notFound.push(Number(cui) || cui)
    }
    // ANAF answers 404 (body still JSON) when none of the CUIs is found.
    return c.json(
      { cod: found.length > 0 ? 200 : 404, message: found.length > 0 ? 'SUCCESS' : 'NOT_FOUND', found, notFound },
      found.length > 0 ? 200 : 404,
    )
  }
  // The real path, and the one the previous simulator used.
  app.post('/PlatitorTvaRest/api/v9/ws/tva', vatLookup)
  app.post('/api/PlatitorTvaRest/v9/tva', vatLookup)

  const standardError = 'Valorile acceptate pentru parametrul standard sunt FACT1 si FCN'

  app.post('/prod/FCTEL/rest/validare/:standard', async (c) => {
    const standard = c.req.param('standard')
    const traceId = randomUUID()
    const nok = (messages: string[]) =>
      c.text(JSON.stringify({ stare: 'nok', Messages: messages.map((message) => ({ message })), trace_id: traceId }))
    if (standard !== 'FACT1' && standard !== 'FCN') return nok([standardError])
    const body = new Uint8Array(await c.req.arrayBuffer())
    const response = await relay.post(`/prod/FCTEL/rest/validare/${standard}`, body)
    if (response === 'too-large') return nok([relay.failureText['too-large']])
    if (typeof response !== 'string') {
      const text = await response.text()
      try {
        JSON.parse(text)
        return c.text(text, response.status === 200 ? 200 : 502)
      } catch {
        // not ANAF's JSON (a WAF page, an outage) — fall back below
      }
    }
    // ANAF unavailable or the relay budget used up: answer from the local checks.
    const errors = validateLocally({ document: parseInvoiceDocument(new TextDecoder().decode(body)), b2c: true })
    return errors.length === 0 ? c.text(JSON.stringify({ stare: 'ok', trace_id: traceId })) : nok(errors)
  })

  app.post('/prod/FCTEL/rest/transformare/:standard/:skipValidation?', async (c) => {
    const standard = c.req.param('standard')
    if (standard !== 'FACT1' && standard !== 'FCN') {
      return c.text(JSON.stringify({ stare: 'nok', Messages: [{ message: standardError }] }))
    }
    const result = await relay.transform(new Uint8Array(await c.req.arrayBuffer()), standard)
    if ('pdf' in result)
      return c.body(result.pdf as Uint8Array<ArrayBuffer>, 200, { 'Content-Type': 'application/pdf' })
    return c.text(JSON.stringify({ stare: 'nok', Messages: [{ message: result.error }] }), result.throttled ? 429 : 502)
  })

  return app
}
