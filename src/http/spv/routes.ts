/**
 * The per-company SPV view behind an unguessable link: what the company's
 * people would see in ANAF's Spațiul Privat Virtual — invoices sent and
 * received, rejections, the message list — in Romanian, read-only.
 */
import { type Context, Hono } from 'hono'

import type { InvoiceDocument } from '../../domain/invoice.ts'
import { documentTypeNames } from '../../domain/invoice.ts'
import { displayDateTime } from '../../domain/time.ts'
import type { Company, UploadSummary } from '../../store/store.ts'
import { anafError, money, statusPill, tipPill } from '../../ui/format.ts'
import { html, type SafeHtml } from '../../ui/html.ts'
import { renderInvoice } from '../../ui/invoice-view.ts'
import { publicPage } from '../../ui/layout.ts'
import { archiveForUpload } from '../anaf/efactura.ts'
import { contentDisposition } from '../content-disposition.ts'
import type { AppContext, AppEnv } from '../context.ts'

/** The company sent what it uploaded (its own CIF in the `cif` parameter), whatever the XML says. */
const isSentBy = (upload: UploadSummary, cui: string) => upload.cif === cui

const tipLabels: Record<string, string> = {
  'FACTURA TRIMISA': 'Factură trimisă',
  'FACTURA PRIMITA': 'Factură primită',
  'ERORI FACTURA': 'Erori factură',
  'MESAJ CUMPARATOR PRIMIT': 'Mesaj cumpărător primit',
  'MESAJ CUMPARATOR TRANSMIS': 'Mesaj cumpărător transmis',
}

export const spvRoutes = (context: AppContext) => {
  const { store } = context
  const app = new Hono<AppEnv>()

  const notFound = (c: Context) =>
    c.html(
      publicPage({
        title: 'Link invalid · SPV',
        body: html`<div class="card login">
          <h1>Link invalid</h1>
          <p class="muted">Linkul nu mai este valabil. Cereți unul nou.</p>
        </div>`,
      }).toString(),
      404,
    )

  const companyHeader = (company: Company): SafeHtml =>
    html`<div class="page-head">
      <div>
        <h1>${company.name}</h1>
        <p class="subtitle">
          CIF <span class="mono">${company.vatPayer ? `RO${company.cui}` : company.cui}</span>${
            company.registrationNumber ? html` · ${company.registrationNumber}` : ''
          }${company.city ? html` · ${company.city}` : ''}
        </p>
      </div>
    </div>`

  const partyName = (cui: string | null, names: Map<string, string>) =>
    cui
      ? html`${names.get(cui) ?? `CIF ${cui}`}
          <div class="muted small mono">${cui}</div>`
      : html`<span class="muted">—</span>`

  const invoiceTable = (
    base: string,
    uploads: UploadSummary[],
    names: Map<string, string>,
    counterparty: 'buyer' | 'seller',
    empty: string,
  ) =>
    uploads.length === 0
      ? html`<div class="empty">${empty}</div>`
      : html`<table>
          <thead>
            <tr>
              <th>Număr</th>
              <th>Data emiterii</th>
              <th>${counterparty === 'buyer' ? 'Cumpărător' : 'Furnizor'}</th>
              <th class="num">Total</th>
              <th>Stare</th>
              <th>Index încărcare</th>
              <th>Încărcată la</th>
            </tr>
          </thead>
          <tbody>
            ${uploads.map(
              (upload) =>
                html`<tr class="link" data-href="${base}/facturi/${upload.uploadIndex}">
                  <td>
                    <a href="${base}/facturi/${upload.uploadIndex}"><strong>${upload.invoiceNumber ?? '…'}</strong></a>
                  </td>
                  <td class="nowrap">${upload.issueDate ?? ''}</td>
                  <td>${partyName(counterparty === 'buyer' ? upload.buyerCui : upload.sellerCui, names)}</td>
                  <td class="num">${money(upload.payableAmount, upload.currency, 'ro')}</td>
                  <td>${statusPill(upload.status, 'ro')}</td>
                  <td class="mono">${upload.uploadIndex}</td>
                  <td class="nowrap">${displayDateTime(upload.uploadedAt)}</td>
                </tr>`,
            )}
          </tbody>
        </table>`

  app.get('/spv/:token', (c) => {
    const company = store.companies.byShareToken(c.req.param('token'))
    if (!company) return notFound(c)
    const base = `/spv/${c.req.param('token')}`
    const names = new Map(store.companies.list().map((entry) => [entry.cui, entry.name]))
    const uploads = store.uploads.list({ cui: company.cui, limit: 2000 })
    const messages = store.messages.forCif(company.cui, 0, Number.MAX_SAFE_INTEGER, null)
    // Received = what ANAF delivered to this mailbox, exactly as the SPV list shows it.
    const delivered = new Set(
      messages.filter((message) => message.tip === 'FACTURA PRIMITA').map((message) => message.uploadIndex),
    )
    const sent = uploads.filter((upload) => isSentBy(upload, company.cui))
    const received = uploads.filter((upload) => delivered.has(upload.uploadIndex) && !isSentBy(upload, company.cui))
    const pending = sent.some((upload) => upload.status === 'in prelucrare')
    return c.html(
      publicPage({
        title: `${company.name} · SPV (simulare)`,
        refreshSeconds: pending ? 5 : undefined,
        body: html`${companyHeader(company)}
          <div class="stats" style="grid-template-columns: repeat(4, minmax(0, 1fr))">
            <div class="stat">
              <div class="value">${sent.length}</div>
              <div class="label">Facturi transmise</div>
            </div>
            <div class="stat">
              <div class="value">${sent.filter((upload) => upload.status === 'ok').length}</div>
              <div class="label">Validate</div>
            </div>
            <div class="stat">
              <div class="value">
                ${sent.filter((upload) => upload.status === 'nok' || upload.status === 'XML cu erori nepreluat de sistem').length}
              </div>
              <div class="label">Respinse</div>
            </div>
            <div class="stat">
              <div class="value">${received.length}</div>
              <div class="label">Facturi primite</div>
            </div>
          </div>
          <div class="card flush">
            <h2>Facturi transmise</h2>
            ${invoiceTable(base, sent, names, 'buyer', 'Nicio factură transmisă.')}
          </div>
          <div class="card flush">
            <h2>Facturi primite</h2>
            ${invoiceTable(base, received, names, 'seller', 'Nicio factură primită.')}
          </div>
          <div class="card flush">
            <h2>Răspunsuri factură (mesaje SPV)</h2>
            ${
              messages.length === 0
                ? html`<div class="empty">Niciun mesaj.</div>`
                : html`<table>
                    <thead>
                      <tr>
                        <th>Data creare</th>
                        <th>Tip</th>
                        <th>Index încărcare</th>
                        <th>Id descărcare</th>
                        <th>Detalii</th>
                        <th></th>
                      </tr>
                    </thead>
                    <tbody>
                      ${messages.map(
                        (message) =>
                          html`<tr>
                            <td class="nowrap">${displayDateTime(message.createdAt)}</td>
                            <td>${tipPill(tipLabels[message.tip] ?? message.tip)}</td>
                            <td class="mono">
                              <a href="${base}/facturi/${message.uploadIndex}">${message.uploadIndex}</a>
                            </td>
                            <td class="mono">${message.id}</td>
                            <td class="small">${message.detalii}</td>
                            <td>
                              <a class="button small" href="${base}/facturi/${message.uploadIndex}/zip">Descarcă</a>
                            </td>
                          </tr>`,
                      )}
                    </tbody>
                  </table>`
            }
          </div>`,
      }).toString(),
    )
  })

  /** The upload, when this company may see it: it uploaded it, or its mailbox has a message about it. */
  const visibleUpload = (company: Company, uploadIndex: string) => {
    const upload = store.uploads.get(uploadIndex)
    if (!upload) return undefined
    const inMailbox = store.messages.forUpload(upload.uploadIndex).some((message) => message.cif === company.cui)
    return isSentBy(upload, company.cui) || inMailbox ? upload : undefined
  }

  app.get('/spv/:token/facturi/:index', (c) => {
    const company = store.companies.byShareToken(c.req.param('token'))
    if (!company) return notFound(c)
    const upload = visibleUpload(company, c.req.param('index'))
    if (!upload) return notFound(c)
    const base = `/spv/${c.req.param('token')}`
    const document = upload.document ? (JSON.parse(upload.document) as InvoiceDocument) : null
    const pending = upload.status === 'in prelucrare'
    const typeName = upload.typeCode ? documentTypeNames[upload.typeCode]?.ro : undefined
    const mailboxMessages = store.messages
      .forUpload(upload.uploadIndex)
      .filter((message) => message.cif === company.cui)
    return c.html(
      publicPage({
        title: `${typeName ?? 'Factură'} ${upload.invoiceNumber ?? upload.uploadIndex} · SPV (simulare)`,
        refreshSeconds: pending ? 5 : undefined,
        headerRight: html`<a href="${base}">← ${company.name}</a>`,
        body: html`<div class="page-head">
            <div>
              <h1>${typeName ?? 'Factură'} ${upload.invoiceNumber ?? ''} ${statusPill(upload.status, 'ro')}</h1>
              <p class="subtitle">
                Index încărcare <span class="mono">${upload.uploadIndex}</span> · încărcată la
                ${displayDateTime(upload.uploadedAt)}${upload.processedAt ? html` · prelucrată la ${displayDateTime(upload.processedAt)}` : ''}
              </p>
            </div>
            <div class="actions">
              <a class="button" href="${base}/facturi/${upload.uploadIndex}/xml">XML</a>
              ${upload.downloadId ? html`<a class="button" href="${base}/facturi/${upload.uploadIndex}/zip">Descarcă ZIP</a>` : ''}
              ${document ? html`<a class="button primary" href="${base}/facturi/${upload.uploadIndex}/pdf" target="_blank">PDF (ANAF)</a>` : ''}
            </div>
          </div>
          ${
            pending
              ? html`<div class="notice warn">Factura este în curs de prelucrare. Pagina se actualizează automat.</div>`
              : upload.status === 'ok'
                ? html`<div class="notice ok">
                    Factura a fost validată și
                    ${upload.buyerCui && upload.endpoint === 'upload' ? 'transmisă cumpărătorului' : 'înregistrată'}.
                  </div>`
                : html`<div class="notice bad">
                    <strong>Factura a fost respinsă.</strong>
                    ${
                      upload.errors.length > 0
                        ? html`<ul class="errors" style="margin-top: 8px">
                            ${upload.errors.map((error) => html`<li>${anafError(error)}</li>`)}
                          </ul>`
                        : ''
                    }
                  </div>`
          }
          ${
            mailboxMessages.length > 0
              ? html`<div class="card flush">
                  <h2>Mesaje SPV</h2>
                  <table>
                    <thead>
                      <tr>
                        <th>Data creare</th>
                        <th>Tip</th>
                        <th>Id descărcare</th>
                        <th>Detalii</th>
                      </tr>
                    </thead>
                    <tbody>
                      ${mailboxMessages.map(
                        (message) =>
                          html`<tr>
                            <td class="nowrap">${displayDateTime(message.createdAt)}</td>
                            <td>${tipPill(tipLabels[message.tip] ?? message.tip)}</td>
                            <td class="mono">${message.id}</td>
                            <td class="small">${message.detalii}</td>
                          </tr>`,
                      )}
                    </tbody>
                  </table>
                </div>`
              : ''
          }
          <div class="card">
            ${
              document
                ? renderInvoice(document, 'ro')
                : html`<p class="muted">
                    ${pending ? 'Detaliile apar după prelucrare.' : 'Documentul nu poate fi afișat.'}
                  </p>`
            }
          </div>`,
      }).toString(),
    )
  })

  app.get('/spv/:token/facturi/:index/xml', (c) => {
    const company = store.companies.byShareToken(c.req.param('token'))
    const upload = company ? visibleUpload(company, c.req.param('index')) : undefined
    if (!upload) return notFound(c)
    return c.body(upload.xml as Uint8Array<ArrayBuffer>, 200, {
      'Content-Type': 'application/xml; charset=utf-8',
      'Content-Disposition': contentDisposition('attachment', `${upload.invoiceNumber ?? upload.uploadIndex}.xml`),
    })
  })

  app.get('/spv/:token/facturi/:index/zip', (c) => {
    const company = store.companies.byShareToken(c.req.param('token'))
    const upload = company ? visibleUpload(company, c.req.param('index')) : undefined
    const archive = upload ? archiveForUpload(context, upload.uploadIndex) : null
    if (!upload || !archive) return notFound(c)
    return c.body(archive as Uint8Array<ArrayBuffer>, 200, {
      'Content-Type': 'application/zip',
      'Content-Disposition': contentDisposition('attachment', `${upload.downloadId}.zip`),
    })
  })

  app.get('/spv/:token/facturi/:index/pdf', async (c) => {
    const company = store.companies.byShareToken(c.req.param('token'))
    const upload = company ? visibleUpload(company, c.req.param('index')) : undefined
    if (!company || !upload) return notFound(c)
    const result = await context.relay.transform(upload.xml, upload.standard === 'CN' ? 'FCN' : 'FACT1')
    if ('pdf' in result) {
      return c.body(result.pdf as Uint8Array<ArrayBuffer>, 200, {
        'Content-Type': 'application/pdf',
        'Content-Disposition': contentDisposition('inline', `${upload.invoiceNumber ?? upload.uploadIndex}.pdf`),
      })
    }
    return c.html(
      publicPage({
        title: 'PDF indisponibil · SPV',
        body: html`<div class="card">
          <h1>PDF indisponibil</h1>
          <p class="muted">Serviciul ANAF de transformare XML → PDF nu a răspuns.</p>
          <pre class="code">${result.error}</pre>
        </div>`,
      }).toString(),
      502,
    )
  })

  return app
}
