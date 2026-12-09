/**
 * The admin console: every invoice that reached the simulator, the companies
 * and SPV users, OAuth apps and tokens, the API log, and the runtime settings.
 */
import { createHash, randomBytes } from 'node:crypto'

import { type Context, Hono } from 'hono'

import { companyConfigSchema, userConfigSchema } from '../../config.ts'
import { normalizeCui } from '../../domain/cui.ts'
import { faultKinds, isFaultKind } from '../../domain/faults.ts'
import type { InvoiceDocument } from '../../domain/invoice.ts'
import { applyFileConfig } from '../../domain/provisioning.ts'
import { settingsPatchSchema } from '../../domain/settings.ts'
import { displayDateTime } from '../../domain/time.ts'
import type { Company, UploadSummary } from '../../store/store.ts'
import { anafError, money, statusPill, tipPill } from '../../ui/format.ts'
import { html, type SafeHtml } from '../../ui/html.ts'
import { renderInvoice } from '../../ui/invoice-view.ts'
import { type ConsoleSection, consolePage } from '../../ui/layout.ts'
import { prettyXml } from '../../ui/xml-pretty.ts'
import { archiveForUpload } from '../anaf/efactura.ts'
import { contentDisposition } from '../content-disposition.ts'
import { type AppContext, type AppEnv, publicOrigin } from '../context.ts'

type FormData = Record<string, string | File | (string | File)[]>

const field = (form: FormData, name: string): string => {
  const value = form[name]
  return typeof value === 'string' ? value.trim() : ''
}

const optional = (value: string): string | undefined => value || undefined

const splitList = (value: string): string[] => value.split(/[\s,;]+/).filter(Boolean)

const sourcePill = (source: string): SafeHtml =>
  source === 'config'
    ? html`<span class="pill pill-config" title="Declared in the config file — edit it there">config</span>`
    : source === 'invoice'
      ? html`<span class="pill pill-neutral" title="Learned from an uploaded invoice">from invoice</span>`
      : html`<span class="pill pill-neutral">console</span>`

const notice = (c: Context): SafeHtml => {
  const ok = c.req.query('ok')
  const error = c.req.query('error')
  return html`${ok ? html`<div class="notice ok">${ok}</div>` : ''}${error ? html`<div class="notice bad">${error}</div>` : ''}`
}

const back = (path: string, kind: 'ok' | 'error', message: string): string =>
  `${path}${path.includes('?') ? '&' : '?'}${kind}=${encodeURIComponent(message)}`

export const consoleRoutes = (context: AppContext) => {
  const { store } = context
  const app = new Hono<AppEnv>()

  const page = (c: Context, title: string, section: ConsoleSection, body: SafeHtml, refreshSeconds?: number) =>
    c.html(
      consolePage({ title, section, body, refreshSeconds, signedIn: Boolean(context.config.adminPassword) }).toString(),
    )

  const companyNames = (): Map<string, string> =>
    new Map(store.companies.list().map((company) => [company.cui, company.name]))

  const partyCell = (cui: string | null, names: Map<string, string>): SafeHtml =>
    cui
      ? html`<a href="/companies/${cui}">${names.get(cui) ?? `CUI ${cui}`}</a>
          <div class="muted small mono">${cui}</div>`
      : html`<span class="muted">—</span>`

  const uploadsTable = (uploads: UploadSummary[], names: Map<string, string>): SafeHtml =>
    uploads.length === 0
      ? html`<div class="empty">No invoices yet.</div>`
      : html`<table>
          <thead>
            <tr>
              <th>Uploaded</th>
              <th>Index</th>
              <th>Seller</th>
              <th>Buyer</th>
              <th>Number</th>
              <th>Issued</th>
              <th class="num">Total</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            ${uploads.map(
              (upload) =>
                html`<tr class="link" data-href="/invoices/${upload.uploadIndex}">
                  <td class="nowrap">${displayDateTime(upload.uploadedAt)}</td>
                  <td class="mono"><a href="/invoices/${upload.uploadIndex}">${upload.uploadIndex}</a></td>
                  <td>
                    ${partyCell(upload.sellerCui ?? (upload.status === 'in prelucrare' ? upload.cif : null), names)}
                  </td>
                  <td>${partyCell(upload.buyerCui, names)}</td>
                  <td>
                    ${upload.invoiceNumber ?? html`<span class="muted">${upload.status === 'in prelucrare' ? '…' : '—'}</span>`}
                    ${upload.endpoint === 'uploadb2c' ? html` <span class="pill pill-neutral">B2C</span>` : ''}
                    ${upload.standard !== 'UBL' ? html` <span class="pill pill-neutral">${upload.standard}</span>` : ''}
                  </td>
                  <td class="nowrap">${upload.issueDate ?? ''}</td>
                  <td class="num">${money(upload.payableAmount, upload.currency, 'en')}</td>
                  <td>${statusPill(upload.status, 'en')}</td>
                </tr>`,
            )}
          </tbody>
        </table>`

  // ── Invoices ──────────────────────────────────────────────────────────────

  app.get('/', (c) => {
    const cui = normalizeCui(c.req.query('cui')) ?? undefined
    const status = c.req.query('status') || undefined
    const uploads = store.uploads.list({ cui, status })
    const counts = store.uploads.counts()
    const companies = store.companies.list()
    const names = new Map(companies.map((company) => [company.cui, company.name]))
    const pending = counts['in prelucrare'] > 0
    return page(
      c,
      'Invoices',
      'invoices',
      html`<div class="page-head">
          <div>
            <h1>Invoices</h1>
            <p class="subtitle">Everything uploaded to the simulated e-Factura, newest first.</p>
          </div>
          ${
            pending
              ? html`<form method="post" action="/process-now">
                  <button type="submit">Process pending now</button>
                </form>`
              : ''
          }
        </div>
        ${notice(c)}
        <div class="stats">
          <div class="stat">
            <div class="value">${companies.length}</div>
            <div class="label">Companies</div>
          </div>
          <div class="stat">
            <div class="value">${Object.values(counts).reduce((sum, count) => sum + count, 0)}</div>
            <div class="label">Invoices</div>
          </div>
          <div class="stat">
            <div class="value">${counts['in prelucrare']}</div>
            <div class="label">In prelucrare</div>
          </div>
          <div class="stat">
            <div class="value">${counts.ok}</div>
            <div class="label">Accepted (ok)</div>
          </div>
          <div class="stat">
            <div class="value">${counts.nok + counts['XML cu erori nepreluat de sistem']}</div>
            <div class="label">Rejected</div>
          </div>
        </div>
        <div class="card flush">
          <form class="filters" method="get" action="/">
            <div class="field">
              <label>Company</label>
              <select name="cui">
                <option value="">All companies</option>
                ${companies.map(
                  (company) =>
                    html`<option value="${company.cui}" ${company.cui === cui ? 'selected' : ''}>
                      ${company.name} (${company.cui})
                    </option>`,
                )}
              </select>
            </div>
            <div class="field">
              <label>Status</label>
              <select name="status">
                <option value="">Any</option>
                ${['in prelucrare', 'ok', 'nok', 'XML cu erori nepreluat de sistem'].map(
                  (value) => html`<option value="${value}" ${value === status ? 'selected' : ''}>${value}</option>`,
                )}
              </select>
            </div>
            <button type="submit">Filter</button>
          </form>
          ${
            uploads.length === 0 && !cui && !status
              ? html`<div class="empty">
                  No invoices yet. Point the ERP at this simulator — see <a href="/apps">Apps &amp; tokens</a> for the
                  settings.
                </div>`
              : uploadsTable(uploads, names)
          }
        </div>`,
      pending ? 3 : undefined,
    )
  })

  app.post('/process-now', async (c) => {
    store.uploads.expedite(context.now())
    await context.processor.settleDue()
    return c.redirect(back('/', 'ok', 'Pending uploads processed.'))
  })

  app.get('/invoices/:index', (c) => {
    const upload = store.uploads.get(c.req.param('index'))
    if (!upload) return c.notFound()
    const names = companyNames()
    const document = upload.document ? (JSON.parse(upload.document) as InvoiceDocument) : null
    const messages = store.messages.forUpload(upload.uploadIndex)
    const calls = store.apiLog.list({ uploadIndex: upload.uploadIndex, limit: 200 }).reverse()
    const user = store.users.get(upload.userId)
    const registered = store.apps.get(upload.clientId)
    const xml = new TextDecoder().decode(upload.xml)
    const sha256 = createHash('sha256').update(upload.xml).digest('hex')
    const pending = upload.status === 'in prelucrare'
    return page(
      c,
      `Invoice ${upload.invoiceNumber ?? upload.uploadIndex}`,
      'invoices',
      html`<div class="page-head">
          <div>
            <h1>
              ${upload.invoiceNumber ? `Invoice ${upload.invoiceNumber}` : `Upload ${upload.uploadIndex}`}
              ${statusPill(upload.status, 'en')}
            </h1>
            <p class="subtitle">
              index_incarcare <span class="mono">${upload.uploadIndex}</span>${
                upload.downloadId ? html` · id_descarcare <span class="mono">${upload.downloadId}</span>` : ''
              }
            </p>
          </div>
          <div class="actions">
            <a class="button" href="/invoices/${upload.uploadIndex}/xml">Uploaded XML</a>
            ${upload.downloadId ? html`<a class="button" href="/invoices/${upload.uploadIndex}/zip">ZIP (descarcare)</a>` : ''}
            ${document ? html`<a class="button" href="/invoices/${upload.uploadIndex}/pdf" target="_blank">ANAF PDF</a>` : ''}
          </div>
        </div>
        ${notice(c)}
        ${
          upload.forcedOutcome === 'upload-lost-response'
            ? html`<div class="notice warn">
                An "upload-lost-response" fault lost this upload's answer: the client got HTTP 502 and never received
                index_incarcare ${upload.uploadIndex}.
              </div>`
            : ''
        }
        ${
          pending
            ? html`<div class="notice warn">
                Processing — validates at
                ${displayDateTime(upload.processAt)}${
                  upload.forcedOutcome === 'stuck'
                    ? ' (held by a "stuck" fault; clear the faults in Settings to release it)'
                    : ''
                }.
                <form class="inline" method="post" action="/process-now">
                  <button class="small" type="submit">Process now</button>
                </form>
              </div>`
            : ''
        }
        ${
          upload.errors.length > 0
            ? html`<div class="card">
                <h2>Errors (${upload.errors.length})</h2>
                <ul class="errors">
                  ${upload.errors.map((error) => html`<li>${anafError(error)}</li>`)}
                </ul>
              </div>`
            : ''
        }
        <div class="grid grid-2">
          <div class="card">
            <h2>ANAF record</h2>
            <dl class="facts">
              <dt>Status</dt>
              <dd>${statusPill(upload.status, 'en')} <span class="muted small">${upload.validator ?? ''}</span></dd>
              <dt>Endpoint</dt>
              <dd class="mono">
                ${upload.environment}/FCTEL/rest/${upload.endpoint}?standard=${upload.standard}&amp;cif=${upload.cif}${
                  upload.extern ? '&extern=DA' : ''
                }${upload.autofactura ? '&autofactura=DA' : ''}${upload.executare ? '&executare=DA' : ''}
              </dd>
              <dt>Uploaded</dt>
              <dd>${displayDateTime(upload.uploadedAt)}</dd>
              <dt>Processed</dt>
              <dd>${upload.processedAt ? displayDateTime(upload.processedAt) : '—'}</dd>
              <dt>Uploaded by</dt>
              <dd>
                ${user ? html`<a href="/users#${user.id}">${user.name}</a>` : upload.userId} via
                ${registered?.name ?? upload.clientId}
              </dd>
              <dt>File</dt>
              <dd>
                ${upload.size.toLocaleString('en')} bytes ·
                <span class="mono small">sha256 ${sha256.slice(0, 16)}…</span>
              </dd>
            </dl>
          </div>
          <div class="card">
            <h2>SPV messages</h2>
            ${
              messages.length === 0
                ? html`<p class="muted">
                    ${pending ? 'None yet — posted when processing ends.' : 'None (no download id).'}
                  </p>`
                : html`<table>
                    <thead>
                      <tr>
                        <th>Mailbox</th>
                        <th>tip</th>
                        <th>id</th>
                      </tr>
                    </thead>
                    <tbody>
                      ${messages.map(
                        (message) =>
                          html`<tr>
                              <td>${partyCell(message.cif, names)}</td>
                              <td>${tipPill(message.tip)}</td>
                              <td class="mono">${message.id}</td>
                            </tr>
                            <tr>
                              <td colspan="3" class="small muted mono" style="border-top: none; padding-top: 0">
                                ${message.detalii}
                              </td>
                            </tr>`,
                      )}
                    </tbody>
                  </table>`
            }
          </div>
        </div>
        <div class="card">
          ${
            document
              ? renderInvoice(document, 'en')
              : html`<p class="muted">
                  ${pending ? 'The invoice is read when processing ends.' : 'Not an invoice document the simulator can read.'}
                </p>`
          }
        </div>
        <div class="card flush">
          <h2>API calls for this invoice (${calls.length})</h2>
          ${
            calls.length === 0
              ? html`<div class="empty">None logged.</div>`
              : html`<table>
                  <thead>
                    <tr>
                      <th>Time</th>
                      <th>Request</th>
                      <th>Status</th>
                      <th class="num">ms</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${calls.map(
                      (call) =>
                        html`<tr class="link" data-href="/log/${call.id}">
                          <td class="nowrap">${displayDateTime(call.at)}</td>
                          <td class="mono small request">
                            <a href="/log/${call.id}"
                              >${call.method} ${call.path}${call.query ? `?${call.query}` : ''}</a
                            >
                          </td>
                          <td>${call.status}</td>
                          <td class="num">${call.durationMs}</td>
                        </tr>`,
                    )}
                  </tbody>
                </table>`
          }
        </div>
        <div class="card">
          <details>
            <summary>Uploaded XML</summary>
            <pre class="code">${prettyXml(xml)}</pre>
          </details>
        </div>`,
      pending ? 3 : undefined,
    )
  })

  app.get('/invoices/:index/xml', (c) => {
    const upload = store.uploads.get(c.req.param('index'))
    if (!upload) return c.notFound()
    return c.body(upload.xml as Uint8Array<ArrayBuffer>, 200, {
      'Content-Type': 'application/xml; charset=utf-8',
      'Content-Disposition': contentDisposition('attachment', `${upload.invoiceNumber ?? upload.uploadIndex}.xml`),
    })
  })

  app.get('/invoices/:index/zip', (c) => {
    const upload = store.uploads.get(c.req.param('index'))
    const archive = upload ? archiveForUpload(context, upload.uploadIndex) : null
    if (!upload || !archive) return c.notFound()
    return c.body(archive as Uint8Array<ArrayBuffer>, 200, {
      'Content-Type': 'application/zip',
      'Content-Disposition': contentDisposition('attachment', `${upload.downloadId}.zip`),
    })
  })

  app.get('/invoices/:index/pdf', async (c) => {
    const upload = store.uploads.get(c.req.param('index'))
    if (!upload) return c.notFound()
    const result = await context.relay.transform(upload.xml, upload.standard === 'CN' ? 'FCN' : 'FACT1')
    if ('pdf' in result) {
      return c.body(result.pdf as Uint8Array<ArrayBuffer>, 200, {
        'Content-Type': 'application/pdf',
        'Content-Disposition': contentDisposition('inline', `${upload.invoiceNumber ?? upload.uploadIndex}.pdf`),
      })
    }
    return page(
      c,
      'ANAF PDF',
      'invoices',
      html`<h1>ANAF PDF unavailable</h1>
        <div class="notice bad" style="white-space: pre-wrap">${result.error}</div>
        <a href="/invoices/${upload.uploadIndex}">← Back to the invoice</a>`,
    )
  })

  // ── Companies ─────────────────────────────────────────────────────────────

  const companyForm = (company: Company | undefined, action: string): SafeHtml =>
    html`<form method="post" action="${action}">
      <div class="form-row">
        <div class="field">
          <label>CUI</label>
          <input
            type="text"
            name="cui"
            value="${company?.cui ?? ''}"
            ${company ? 'readonly' : 'required'}
            placeholder="12345674"
          />
        </div>
        <div class="field">
          <label>Name</label><input type="text" name="name" value="${company?.name ?? ''}" required />
        </div>
        <div class="field">
          <label>Trade Registry no.</label
          ><input type="text" name="registrationNumber" value="${company?.registrationNumber ?? ''}" />
        </div>
      </div>
      <div class="form-row">
        <div class="field">
          <label>Address</label><input type="text" name="address" value="${company?.address ?? ''}" />
        </div>
        <div class="field"><label>City</label><input type="text" name="city" value="${company?.city ?? ''}" /></div>
        <div class="field">
          <label>County</label><input type="text" name="county" value="${company?.county ?? ''}" />
        </div>
        <div class="field">
          <label>Postal code</label><input type="text" name="postalCode" value="${company?.postalCode ?? ''}" />
        </div>
        <div class="field"><label>IBAN</label><input type="text" name="iban" value="${company?.iban ?? ''}" /></div>
      </div>
      <div class="field">
        <label class="check"
          ><input type="checkbox" name="vatPayer" ${company === undefined || company.vatPayer ? 'checked' : ''} /> VAT
          payer</label
        >
      </div>
      <button class="primary" type="submit">${company ? 'Save' : 'Add company'}</button>
    </form>`

  const readCompanyForm = (form: FormData, cui: string) =>
    companyConfigSchema.safeParse({
      cui,
      name: field(form, 'name'),
      vatPayer: field(form, 'vatPayer') === 'on',
      registrationNumber: optional(field(form, 'registrationNumber')),
      address: optional(field(form, 'address')),
      city: optional(field(form, 'city')),
      county: optional(field(form, 'county')),
      postalCode: optional(field(form, 'postalCode')),
      iban: optional(field(form, 'iban')),
    })

  app.get('/companies', (c) => {
    const companies = store.companies.list()
    const uploads = store.uploads.list({ limit: 100_000 })
    const users = store.users.list()
    return page(
      c,
      'Companies',
      'companies',
      html`<div class="page-head">
          <div>
            <h1>Companies</h1>
            <p class="subtitle">
              From the config file, added here, or learned from uploaded invoices. Each has a read-only SPV link for its
              people.
            </p>
          </div>
        </div>
        ${notice(c)}
        <div class="card flush">
          ${
            companies.length === 0
              ? html`<div class="empty">No companies yet.</div>`
              : html`<table>
                  <thead>
                    <tr>
                      <th>Company</th>
                      <th>CUI</th>
                      <th>VAT</th>
                      <th class="num">Sent</th>
                      <th class="num">Received</th>
                      <th class="num">SPV messages</th>
                      <th>SPV users</th>
                      <th>Source</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${companies.map((company) => {
                      const sent = uploads.filter(
                        (upload) => upload.cif === company.cui || upload.sellerCui === company.cui,
                      )
                      const received = uploads.filter(
                        (upload) => upload.buyerCui === company.cui && upload.status === 'ok',
                      )
                      const holders = users.filter((user) => user.cuis.includes(company.cui))
                      return html`<tr class="link" data-href="/companies/${company.cui}">
                        <td><a href="/companies/${company.cui}">${company.name}</a></td>
                        <td class="mono">${company.cui}</td>
                        <td>${company.vatPayer ? 'RO' : '—'}</td>
                        <td class="num">${sent.length}</td>
                        <td class="num">${received.length}</td>
                        <td class="num">${store.messages.countForCif(company.cui)}</td>
                        <td>${holders.map((user) => user.name).join(', ') || html`<span class="muted">none</span>`}</td>
                        <td>${sourcePill(company.source)}</td>
                      </tr>`
                    })}
                  </tbody>
                </table>`
          }
        </div>
        <div class="card">
          <h2>Add a company</h2>
          ${companyForm(undefined, '/companies')}
        </div>`,
    )
  })

  app.post('/companies', async (c) => {
    const form = await c.req.parseBody()
    const parsed = readCompanyForm(form, field(form, 'cui'))
    if (!parsed.success)
      return c.redirect(back('/companies', 'error', parsed.error.issues.map((issue) => issue.message).join('; ')))
    if (store.companies.get(parsed.data.cui))
      return c.redirect(back('/companies', 'error', `Company ${parsed.data.cui} already exists.`))
    store.companies.upsert(
      {
        ...parsed.data,
        registrationNumber: parsed.data.registrationNumber ?? null,
        address: parsed.data.address ?? null,
        city: parsed.data.city ?? null,
        county: parsed.data.county ?? null,
        postalCode: parsed.data.postalCode ?? null,
        iban: parsed.data.iban ?? null,
        source: 'console',
      },
      context.now(),
    )
    return c.redirect(`/companies/${parsed.data.cui}`)
  })

  app.get('/companies/:cui', (c) => {
    const company = store.companies.get(c.req.param('cui'))
    if (!company) return c.notFound()
    const names = companyNames()
    const uploads = store.uploads.list({ cui: company.cui })
    const messages = store.messages.forCif(company.cui, 0, Number.MAX_SAFE_INTEGER, null)
    const holders = store.users.list().filter((user) => user.cuis.includes(company.cui))
    const shareUrl = `${publicOrigin(context, c)}/spv/${company.shareToken}`
    return page(
      c,
      company.name,
      'companies',
      html`<div class="page-head">
          <div>
            <h1>${company.name} ${sourcePill(company.source)}</h1>
            <p class="subtitle">
              CUI
              <span class="mono">${company.cui}</span>${company.vatPayer ? ' · VAT payer (RO' + company.cui + ')' : ''}
            </p>
          </div>
          <div class="actions"><a class="button" href="/?cui=${company.cui}">Invoices</a></div>
        </div>
        ${notice(c)}
        <div class="card">
          <h2>SPV link for this company</h2>
          <p class="muted small">
            Read-only, in Romanian, no login: the company's sent and received invoices and its SPV messages. Anyone with
            the link can open it — regenerate it to cut off old copies.
          </p>
          <div class="copy">
            <input id="share-url" type="text" readonly value="${shareUrl}" />
            <button type="button" data-copy="share-url">Copy</button>
            <a class="button" href="${shareUrl}" target="_blank">Open</a>
            <form class="inline" method="post" action="/companies/${company.cui}/share">
              <button type="submit">Regenerate</button>
            </form>
          </div>
        </div>
        <div class="grid grid-2">
          <div class="card">
            <h2>Details</h2>
            ${
              company.source === 'config'
                ? html`<dl class="facts">
                      <dt>Name</dt>
                      <dd>${company.name}</dd>
                      <dt>Trade Registry</dt>
                      <dd>${company.registrationNumber ?? '—'}</dd>
                      <dt>Address</dt>
                      <dd>
                        ${[company.address, company.city, company.county, company.postalCode].filter(Boolean).join(', ') || '—'}
                      </dd>
                      <dt>IBAN</dt>
                      <dd class="mono">${company.iban ?? '—'}</dd>
                    </dl>
                    <p class="muted small">
                      Declared in ${context.config.fileSource ?? 'the config'} — edit it there.
                    </p>`
                : html`${companyForm(company, `/companies/${company.cui}`)}
                    <form method="post" action="/companies/${company.cui}/delete" style="margin-top: 12px">
                      <button class="danger small" type="submit">Delete company</button>
                    </form>`
            }
          </div>
          <div class="card">
            <h2>SPV users with rights</h2>
            ${
              holders.length === 0
                ? html`<p class="muted">
                    Nobody — no token can upload or list for this CUI. Add it to a user on the
                    <a href="/users">SPV users</a> page.
                  </p>`
                : html`<ul>
                    ${holders.map((user) => html`<li>${user.name} <span class="muted small mono">${user.id}</span></li>`)}
                  </ul>`
            }
          </div>
        </div>
        <div class="card flush">
          <h2>SPV mailbox (${messages.length})</h2>
          <p class="muted small" style="padding: 0 20px">
            What <span class="mono">listaMesajeFactura?cif=${company.cui}</span> returns.
          </p>
          ${
            messages.length === 0
              ? html`<div class="empty">No messages.</div>`
              : html`<table>
                  <thead>
                    <tr>
                      <th>data_creare</th>
                      <th>tip</th>
                      <th>id_solicitare</th>
                      <th>id</th>
                      <th>detalii</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${messages.map(
                      (message) =>
                        html`<tr class="link" data-href="/invoices/${message.uploadIndex}">
                          <td class="nowrap">${displayDateTime(message.createdAt)}</td>
                          <td>${tipPill(message.tip)}</td>
                          <td class="mono"><a href="/invoices/${message.uploadIndex}">${message.uploadIndex}</a></td>
                          <td class="mono">${message.id}</td>
                          <td class="small">${message.detalii}</td>
                        </tr>`,
                    )}
                  </tbody>
                </table>`
          }
        </div>
        <div class="card flush">
          <h2>Invoices (${uploads.length})</h2>
          ${uploadsTable(uploads, names)}
        </div>`,
    )
  })

  app.post('/companies/:cui', async (c) => {
    const company = store.companies.get(c.req.param('cui'))
    if (!company) return c.notFound()
    if (company.source === 'config')
      return c.redirect(back(`/companies/${company.cui}`, 'error', 'Declared in the config file — edit it there.'))
    const form = await c.req.parseBody()
    const parsed = readCompanyForm(form, company.cui)
    if (!parsed.success)
      return c.redirect(
        back(`/companies/${company.cui}`, 'error', parsed.error.issues.map((issue) => issue.message).join('; ')),
      )
    store.companies.upsert(
      {
        ...parsed.data,
        registrationNumber: parsed.data.registrationNumber ?? null,
        address: parsed.data.address ?? null,
        city: parsed.data.city ?? null,
        county: parsed.data.county ?? null,
        postalCode: parsed.data.postalCode ?? null,
        iban: parsed.data.iban ?? null,
        source: 'console',
      },
      context.now(),
    )
    return c.redirect(back(`/companies/${company.cui}`, 'ok', 'Saved.'))
  })

  app.post('/companies/:cui/share', (c) => {
    store.companies.regenerateShareToken(c.req.param('cui'))
    return c.redirect(
      back(`/companies/${c.req.param('cui')}`, 'ok', 'New SPV link created; the old one no longer works.'),
    )
  })

  app.post('/companies/:cui/delete', (c) => {
    const company = store.companies.get(c.req.param('cui'))
    if (company && company.source !== 'config') store.companies.delete(company.cui)
    return c.redirect(back('/companies', 'ok', 'Company deleted (its invoices and messages stay).'))
  })

  // ── SPV users ─────────────────────────────────────────────────────────────

  app.get('/users', (c) => {
    const users = store.users.list()
    const names = companyNames()
    const pairs = store.tokens.listPairs()
    const now = context.now()
    return page(
      c,
      'SPV users',
      'users',
      html`<div class="page-head">
          <div>
            <h1>SPV users</h1>
            <p class="subtitle">
              The people who "sign in with a certificate" on the authorize page. A token can only act for the CUIs its
              user has SPV rights for.
            </p>
          </div>
        </div>
        ${notice(c)}
        <div class="card flush">
          ${
            users.length === 0
              ? html`<div class="empty">No SPV users. Add one below or in the config file.</div>`
              : html`<table>
                  <thead>
                    <tr>
                      <th>Name</th>
                      <th>Id</th>
                      <th>SPV rights for</th>
                      <th class="num">Live tokens</th>
                      <th>Source</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    ${users.map(
                      (user) =>
                        html`<tr id="${user.id}">
                          <td>
                            <strong>${user.name}</strong>
                            <div class="muted small mono">serial ${user.serial}</div>
                          </td>
                          <td class="mono">${user.id}</td>
                          <td>
                            ${
                              user.cuis.length === 0
                                ? html`<span class="muted">none</span>`
                                : user.cuis.map(
                                    (cui) =>
                                      html`<div>
                                        <a href="/companies/${cui}">${names.get(cui) ?? 'unknown company'}</a>
                                        <span class="mono small muted">${cui}</span>
                                      </div>`,
                                  )
                            }
                          </td>
                          <td class="num">
                            ${pairs.filter((pair) => pair.userId === user.id && pair.revokedAt === null && pair.expiresAt > now).length}
                          </td>
                          <td>${sourcePill(user.source)}</td>
                          <td>
                            ${
                              user.source === 'config'
                                ? ''
                                : html`<details>
                                    <summary class="small">Edit</summary>
                                    <form method="post" action="/users/${user.id}">
                                      <div class="field">
                                        <label>Name</label
                                        ><input type="text" name="name" value="${user.name}" required />
                                      </div>
                                      <div class="field">
                                        <label>CUIs</label
                                        ><input type="text" name="cuis" value="${user.cuis.join(', ')}" />
                                      </div>
                                      <button class="primary small" type="submit">Save</button>
                                    </form>
                                    <form method="post" action="/users/${user.id}/delete" style="margin-top: 8px">
                                      <button class="danger small" type="submit">Delete</button>
                                    </form>
                                  </details>`
                            }
                          </td>
                        </tr>`,
                    )}
                  </tbody>
                </table>`
          }
        </div>
        <div class="card">
          <h2>Add an SPV user</h2>
          <form method="post" action="/users">
            <div class="form-row">
              <div class="field">
                <label>Id</label><input type="text" name="id" required placeholder="ion.popescu" />
              </div>
              <div class="field">
                <label>Name</label><input type="text" name="name" required placeholder="Ion Popescu" />
              </div>
              <div class="field">
                <label>CUIs with SPV rights</label><input type="text" name="cuis" placeholder="12345674, 23456783" />
              </div>
            </div>
            <button class="primary" type="submit">Add user</button>
          </form>
        </div>`,
    )
  })

  const saveUser = async (c: Context, id: string, redirectTo: string) => {
    const form = await c.req.parseBody()
    const parsed = userConfigSchema.safeParse({ id, name: field(form, 'name'), cuis: splitList(field(form, 'cuis')) })
    if (!parsed.success)
      return c.redirect(back(redirectTo, 'error', parsed.error.issues.map((issue) => issue.message).join('; ')))
    store.users.upsert({ ...parsed.data, source: 'console' }, context.now())
    return c.redirect(back('/users', 'ok', `Saved ${parsed.data.name}.`))
  }

  app.post('/users', async (c) => {
    const form = await c.req.parseBody()
    const id = field(form, 'id')
    if (store.users.get(id)) return c.redirect(back('/users', 'error', `User ${id} already exists.`))
    const parsed = userConfigSchema.safeParse({ id, name: field(form, 'name'), cuis: splitList(field(form, 'cuis')) })
    if (!parsed.success)
      return c.redirect(back('/users', 'error', parsed.error.issues.map((issue) => issue.message).join('; ')))
    store.users.upsert({ ...parsed.data, source: 'console' }, context.now())
    return c.redirect(back('/users', 'ok', `Added ${parsed.data.name}.`))
  })

  app.post('/users/:id', (c) => {
    const user = store.users.get(c.req.param('id'))
    if (!user || user.source === 'config')
      return c.redirect(back('/users', 'error', 'This user is declared in the config file.'))
    return saveUser(c, user.id, '/users')
  })

  app.post('/users/:id/delete', (c) => {
    const user = store.users.get(c.req.param('id'))
    if (user && user.source !== 'config') store.users.delete(user.id)
    return c.redirect(back('/users', 'ok', 'User deleted; their tokens stop working.'))
  })

  // ── Apps & tokens ─────────────────────────────────────────────────────────

  app.get('/apps', (c) => {
    const apps = store.apps.list()
    const pairs = store.tokens.listPairs()
    const users = new Map(store.users.list().map((user) => [user.id, user.name]))
    const origin = publicOrigin(context, c)
    const now = context.now()
    const firstApp = apps[0]
    return page(
      c,
      'Apps & tokens',
      'apps',
      html`<div class="page-head">
          <div>
            <h1>Apps &amp; tokens</h1>
            <p class="subtitle">OAuth applications (ANAF's InregOauth) and the token pairs issued to them.</p>
          </div>
        </div>
        ${notice(c)}
        <div class="card">
          <h2>Connect the ERP</h2>
          <pre class="code">
ANAF_ENVIRONMENT=simulator
ANAF_LOGIN_BASE_URL=${origin}
ANAF_EFACTURA_BASE_URL=${origin}/prod/FCTEL/rest
ANAF_VAT_LOOKUP_URL=${origin}/PlatitorTvaRest/api/v9/ws/tva
ANAF_VALIDATE_URL=${origin}/prod/FCTEL/rest/validare/FACT1
ANAF_CLIENT_ID=${firstApp?.clientId ?? '<register an app below>'}
ANAF_CLIENT_SECRET=${firstApp ? '<its secret>' : '<register an app below>'}
ANAF_OAUTH_REDIRECT_URI=${firstApp?.redirectUris[0] ?? 'http://localhost:3000/api/anaf/oauth/callback'}</pre>
        </div>
        <div class="card flush">
          <h2>Applications</h2>
          ${
            apps.length === 0
              ? html`<div class="empty">No applications.</div>`
              : html`<table>
                  <thead>
                    <tr>
                      <th>Name</th>
                      <th>client_id</th>
                      <th>client_secret</th>
                      <th>Redirect URIs</th>
                      <th>Source</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    ${apps.map(
                      (registered) =>
                        html`<tr>
                          <td><strong>${registered.name}</strong></td>
                          <td class="mono">${registered.clientId}</td>
                          <td class="mono">
                            <details>
                              <summary class="small">show</summary>
                              ${registered.clientSecret}
                            </details>
                          </td>
                          <td class="small">
                            ${registered.redirectUris.map((uri) => html`<div class="mono">${uri}</div>`)}
                          </td>
                          <td>${sourcePill(registered.source)}</td>
                          <td>
                            ${
                              registered.source === 'config'
                                ? ''
                                : html`<form method="post" action="/apps/${registered.clientId}/delete">
                                    <button class="danger small" type="submit">Delete</button>
                                  </form>`
                            }
                          </td>
                        </tr>`,
                    )}
                  </tbody>
                </table>`
          }
        </div>
        <div class="card">
          <h2>Register an application</h2>
          <form method="post" action="/apps">
            <div class="form-row">
              <div class="field">
                <label>Name</label><input type="text" name="name" required placeholder="my-erp-staging" />
              </div>
              <div class="field">
                <label>client_id</label><input type="text" name="clientId" placeholder="generated when empty" />
              </div>
              <div class="field">
                <label>client_secret</label><input type="text" name="clientSecret" placeholder="generated when empty" />
              </div>
            </div>
            <div class="field">
              <label>Redirect URIs</label>
              <input
                type="text"
                name="redirectUris"
                required
                placeholder="https://erp-staging.example.com/api/anaf/oauth/callback"
              />
              <div class="hint">One or more, separated by spaces or commas.</div>
            </div>
            <button class="primary" type="submit">Register</button>
          </form>
        </div>
        <div class="card flush">
          <h2>Token pairs</h2>
          ${
            pairs.length === 0
              ? html`<div class="empty">No tokens issued yet.</div>`
              : html`<table>
                  <thead>
                    <tr>
                      <th>Issued</th>
                      <th>User</th>
                      <th>App</th>
                      <th>Access token</th>
                      <th>Expires</th>
                      <th>State</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    ${pairs.map((pair) => {
                      const live = pair.revokedAt === null && pair.expiresAt > now
                      return html`<tr>
                        <td class="nowrap">${displayDateTime(pair.issuedAt)}</td>
                        <td>${users.get(pair.userId) ?? pair.userId}</td>
                        <td class="mono small">${pair.clientId}</td>
                        <td class="mono small">${pair.token.slice(0, 18)}…</td>
                        <td class="nowrap">${displayDateTime(pair.expiresAt)}</td>
                        <td>
                          ${
                            live
                              ? html`<span class="pill pill-ok">live</span>`
                              : html`<span class="pill pill-neutral">${pair.revokeReason ?? 'expired'}</span>`
                          }
                        </td>
                        <td>
                          ${
                            live
                              ? html`<form method="post" action="/tokens/${pair.pairId}/revoke">
                                  <button class="small" type="submit">Revoke</button>
                                </form>`
                              : ''
                          }
                        </td>
                      </tr>`
                    })}
                  </tbody>
                </table>`
          }
        </div>`,
    )
  })

  app.post('/apps', async (c) => {
    const form = await c.req.parseBody()
    const name = field(form, 'name')
    const redirectUris = splitList(field(form, 'redirectUris'))
    const invalid = redirectUris.find((uri) => !URL.canParse(uri))
    if (!name || redirectUris.length === 0 || invalid) {
      return c.redirect(
        back('/apps', 'error', invalid ? `"${invalid}" is not a URL.` : 'Name and a redirect URI are required.'),
      )
    }
    const clientId = field(form, 'clientId') || `sim_${randomBytes(12).toString('hex')}`
    if (store.apps.get(clientId)) return c.redirect(back('/apps', 'error', `client_id ${clientId} is taken.`))
    store.apps.upsert(
      {
        name,
        clientId,
        clientSecret: field(form, 'clientSecret') || randomBytes(24).toString('base64url'),
        redirectUris,
        source: 'console',
      },
      context.now(),
    )
    return c.redirect(back('/apps', 'ok', `Registered ${name} (client_id ${clientId}).`))
  })

  app.post('/apps/:clientId/delete', (c) => {
    const registered = store.apps.get(c.req.param('clientId'))
    if (registered && registered.source !== 'config') store.apps.delete(registered.clientId)
    return c.redirect(back('/apps', 'ok', 'Application deleted.'))
  })

  app.post('/tokens/:pairId/revoke', (c) => {
    store.tokens.revokePair(c.req.param('pairId'), 'revoked in console', context.now())
    return c.redirect(back('/apps', 'ok', 'Token pair revoked — the next call with it gets an invalid-token answer.'))
  })

  // ── API log ───────────────────────────────────────────────────────────────

  app.get('/log', (c) => {
    const path = c.req.query('path') || undefined
    const statusQuery = c.req.query('status')
    const status = statusQuery && /^\d+$/.test(statusQuery) ? Number(statusQuery) : undefined
    const entries = store.apiLog.list({ path, status })
    const users = new Map(store.users.list().map((user) => [user.id, user.name]))
    return page(
      c,
      'API log',
      'log',
      html`<div class="page-head">
          <div>
            <h1>API log</h1>
            <p class="subtitle">Every call to the ANAF endpoints (OAuth, e-Factura, VAT, validare), newest first.</p>
          </div>
        </div>
        <div class="card flush">
          <form class="filters" method="get" action="/log">
            <div class="field">
              <label>Path contains</label
              ><input type="text" name="path" value="${path ?? ''}" placeholder="stareMesaj" />
            </div>
            <div class="field">
              <label>HTTP status</label
              ><input type="text" name="status" value="${statusQuery ?? ''}" placeholder="200" />
            </div>
            <button type="submit">Filter</button>
          </form>
          ${
            entries.length === 0
              ? html`<div class="empty">No calls logged.</div>`
              : html`<table>
                  <thead>
                    <tr>
                      <th>Time</th>
                      <th>Request</th>
                      <th>Status</th>
                      <th>User</th>
                      <th>Invoice</th>
                      <th class="num">ms</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${entries.map(
                      (entry) =>
                        html`<tr class="link" data-href="/log/${entry.id}">
                          <td class="nowrap">${displayDateTime(entry.at)}</td>
                          <td class="mono small request">
                            <a href="/log/${entry.id}"
                              >${entry.method} ${entry.path}${entry.query ? `?${entry.query}` : ''}</a
                            >
                          </td>
                          <td>
                            <span class="pill ${entry.status >= 400 ? 'pill-bad' : 'pill-neutral'}"
                              >${entry.status}</span
                            >
                          </td>
                          <td class="small">
                            ${entry.userId ? (users.get(entry.userId) ?? entry.userId) : html`<span class="muted">${entry.clientId ?? ''}</span>`}
                          </td>
                          <td class="mono small">
                            ${entry.uploadIndex ? html`<a href="/invoices/${entry.uploadIndex}">${entry.uploadIndex}</a>` : ''}
                          </td>
                          <td class="num">${entry.durationMs}</td>
                        </tr>`,
                    )}
                  </tbody>
                </table>`
          }
        </div>`,
    )
  })

  app.get('/log/:id', (c) => {
    const entry = /^\d+$/.test(c.req.param('id')) ? store.apiLog.get(Number(c.req.param('id'))) : undefined
    if (!entry) return c.notFound()
    const user = entry.userId ? store.users.get(entry.userId) : undefined
    const body = (content: string | null, contentType: string | null) =>
      content
        ? html`<pre class="code">
${contentType?.includes('xml') || content.trimStart().startsWith('<') ? prettyXml(content) : prettyJson(content)}</pre>`
        : html`<p class="muted">Empty.</p>`
    return page(
      c,
      `${entry.method} ${entry.path}`,
      'log',
      html`<div class="page-head">
          <div>
            <h1 class="mono" style="font-size: 17px">${entry.method} ${entry.path}</h1>
            <p class="subtitle mono small">${entry.query ? `?${entry.query}` : ''}</p>
          </div>
          <div class="actions"><a class="button" href="/log">← API log</a></div>
        </div>
        <div class="card">
          <dl class="facts">
            <dt>Time</dt>
            <dd>${displayDateTime(entry.at)} (${entry.durationMs} ms)</dd>
            <dt>Status</dt>
            <dd>${entry.status}</dd>
            <dt>User</dt>
            <dd>${user?.name ?? entry.userId ?? '—'}</dd>
            <dt>Client</dt>
            <dd class="mono">${entry.clientId ?? '—'}</dd>
            <dt>Invoice</dt>
            <dd>
              ${entry.uploadIndex ? html`<a class="mono" href="/invoices/${entry.uploadIndex}">${entry.uploadIndex}</a>` : '—'}
            </dd>
          </dl>
        </div>
        <div class="grid grid-2">
          <div class="card">
            <h2>Request <span class="muted small">${entry.requestContentType ?? ''}</span></h2>
            ${body(entry.requestBody, entry.requestContentType)}
          </div>
          <div class="card">
            <h2>Response <span class="muted small">${entry.responseContentType ?? ''}</span></h2>
            ${body(entry.responseBody, entry.responseContentType)}
          </div>
        </div>`,
    )
  })

  // ── Settings, faults, reset ───────────────────────────────────────────────

  app.get('/settings', (c) => {
    const settings = store.settings.get()
    const faults = store.faults.list()
    const option = (value: string, current: string, label: string) =>
      html`<option value="${value}" ${value === current ? 'selected' : ''}>${label}</option>`
    return page(
      c,
      'Settings',
      'settings',
      html`<div class="page-head">
          <div>
            <h1>Settings</h1>
            <p class="subtitle">
              Runtime behaviour. Values in the config file's <span class="mono">settings</span> are re-applied at every
              start.
            </p>
          </div>
        </div>
        ${notice(c)}
        <div class="grid grid-2">
          <div class="card">
            <h2>Behaviour</h2>
            <form method="post" action="/settings">
              <div class="field">
                <label>Validation</label>
                <select name="validation">
                  ${option('anaf', settings.validation, "ANAF's real validator (local checks when offline)")}
                  ${option('local', settings.validation, 'Local checks only')}
                  ${option('none', settings.validation, 'Accept everything well-formed')}
                </select>
              </div>
              <div class="field">
                <label>Processing delay (seconds)</label>
                <input
                  type="number"
                  name="processingDelaySeconds"
                  min="0"
                  max="3600"
                  value="${settings.processingDelaySeconds}"
                />
                <div class="hint">How long an upload stays "in prelucrare". Real ANAF: about a minute.</div>
              </div>
              <div class="field">
                <label>Invalid token answer</label>
                <select name="tokenErrorStatus">
                  ${option('401', String(settings.tokenErrorStatus), '401 Unauthorized (observed)')}
                  ${option('403', String(settings.tokenErrorStatus), "403 Forbidden (ANAF's OAuth PDF)")}
                </select>
              </div>
              <div class="form-row">
                <div class="field">
                  <label>Access token lifetime (s)</label>
                  <input
                    type="number"
                    name="accessTokenLifetimeSeconds"
                    min="60"
                    value="${settings.accessTokenLifetimeSeconds}"
                  />
                </div>
                <div class="field">
                  <label>Refresh token lifetime (s)</label>
                  <input
                    type="number"
                    name="refreshTokenLifetimeSeconds"
                    min="60"
                    value="${settings.refreshTokenLifetimeSeconds}"
                  />
                </div>
              </div>
              <div class="field">
                <label class="check"
                  ><input type="checkbox" name="rejectDuplicates" ${settings.rejectDuplicates ? 'checked' : ''} />
                  Reject duplicate invoices (same seller, number, issue date)</label
                >
                <label class="check"
                  ><input type="checkbox" name="enforceLimits" ${settings.enforceLimits ? 'checked' : ''} /> Enforce
                  ANAF's daily quotas and 1000 calls/minute</label
                >
              </div>
              <button class="primary" type="submit">Save</button>
            </form>
          </div>
          <div>
            <div class="card">
              <h2>Faults</h2>
              <p class="muted small">Each armed fault fires once, on the next request it applies to.</p>
              <form method="post" action="/faults">
                <div class="field">
                  <select name="kind">
                    ${Object.entries(faultKinds).map(([kind, label]) => html`<option value="${kind}">${label}</option>`)}
                  </select>
                </div>
                <button class="primary" type="submit">Arm</button>
              </form>
              ${
                faults.length > 0
                  ? html`<h3 style="margin-top: 16px">Armed</h3>
                      <ol class="small">
                        ${faults.map((fault) => html`<li><span class="mono">${fault.kind}</span> — ${faultKinds[fault.kind]}</li>`)}
                      </ol>
                      <form method="post" action="/faults/clear">
                        <button type="submit">Clear all (and release stuck uploads)</button>
                      </form>`
                  : ''
              }
            </div>
            <div class="card">
              <h2>Reset</h2>
              <p class="muted small">
                Deletes every invoice, message, token and log entry, and the companies, users and apps not declared in
                the config. Kept: settings, upload/download numbering (an index the ERP still holds never names another
                invoice) and config entries with their SPV links. The ERP has to reconnect afterwards.
              </p>
              <form method="post" action="/reset" onsubmit="return confirm('Delete all simulator data?')">
                <button class="danger" type="submit">Reset all data</button>
              </form>
            </div>
          </div>
        </div>`,
    )
  })

  app.post('/settings', async (c) => {
    const form = await c.req.parseBody()
    const parsed = settingsPatchSchema.safeParse({
      validation: field(form, 'validation'),
      processingDelaySeconds: Number(field(form, 'processingDelaySeconds')),
      tokenErrorStatus: Number(field(form, 'tokenErrorStatus')),
      accessTokenLifetimeSeconds: Number(field(form, 'accessTokenLifetimeSeconds')),
      refreshTokenLifetimeSeconds: Number(field(form, 'refreshTokenLifetimeSeconds')),
      rejectDuplicates: field(form, 'rejectDuplicates') === 'on',
      enforceLimits: field(form, 'enforceLimits') === 'on',
    })
    if (!parsed.success)
      return c.redirect(
        back(
          '/settings',
          'error',
          parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; '),
        ),
      )
    store.settings.update(parsed.data)
    return c.redirect(back('/settings', 'ok', 'Settings saved.'))
  })

  app.post('/faults', async (c) => {
    const kind = field(await c.req.parseBody(), 'kind')
    if (!isFaultKind(kind)) return c.redirect(back('/settings', 'error', 'Unknown fault.'))
    store.faults.arm(kind, context.now())
    return c.redirect(back('/settings', 'ok', `Armed: ${faultKinds[kind]}.`))
  })

  app.post('/faults/clear', (c) => {
    store.faults.clear()
    store.uploads.releaseStuck(context.now())
    return c.redirect(back('/settings', 'ok', 'Faults cleared.'))
  })

  app.post('/reset', (c) => {
    store.reset()
    applyFileConfig(store, context.config.file, context.now())
    return c.redirect(back('/', 'ok', 'Data deleted. Config entries and their SPV links were kept; reconnect the ERP.'))
  })

  return app
}

const prettyJson = (text: string): string => {
  try {
    return JSON.stringify(JSON.parse(text), null, 2)
  } catch {
    return text
  }
}
