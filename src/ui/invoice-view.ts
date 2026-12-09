/**
 * Renders a parsed e-Factura document as a readable invoice — the same
 * information ANAF's PDF visualisation shows, straight from the uploaded XML.
 */
import { documentTypeNames, type InvoiceDocument, type InvoiceParty } from '../domain/invoice.ts'
import { formatAmount, type Language, money } from './format.ts'
import { html, type SafeHtml } from './html.ts'

const labels = {
  en: {
    seller: 'Seller',
    buyer: 'Buyer',
    number: 'No.',
    issueDate: 'Issue date',
    dueDate: 'Due date',
    deliveryDate: 'Delivery date',
    taxPointDate: 'VAT point date',
    currency: 'Currency',
    vatId: 'VAT ID',
    legalId: 'Registration ID',
    identification: 'Trade Registry no.',
    legalForm: 'Legal info',
    lines: 'Lines',
    item: 'Item',
    quantity: 'Qty',
    unit: 'Unit',
    unitPrice: 'Unit price',
    vat: 'VAT',
    net: 'Net amount',
    vatBreakdown: 'VAT breakdown',
    category: 'Category',
    rate: 'Rate',
    taxable: 'Taxable amount',
    tax: 'VAT amount',
    exemption: 'Exemption reason',
    lineTotal: 'Sum of line net amounts',
    allowances: 'Allowances',
    charges: 'Charges',
    taxExclusive: 'Total without VAT',
    vatTotal: 'Total VAT',
    vatInTaxCurrency: 'Total VAT in accounting currency',
    taxInclusive: 'Total with VAT',
    prepaid: 'Paid amount',
    rounding: 'Rounding',
    payable: 'Amount due',
    notes: 'Notes',
    payment: 'Payment',
    paymentTerms: 'Payment terms',
    account: 'Account',
    reference: 'Payment reference',
    preceding: 'Preceding invoice',
    references: 'References',
    order: 'Order',
    contract: 'Contract',
    buyerReference: 'Buyer reference',
    contact: 'Contact',
    allowanceCharge: 'Document allowances and charges',
    reason: 'Reason',
    amount: 'Amount',
    type: 'Type',
    allowance: 'Allowance',
    charge: 'Charge',
  },
  ro: {
    seller: 'Furnizor',
    buyer: 'Cumpărător',
    number: 'Nr.',
    issueDate: 'Data emiterii',
    dueDate: 'Data scadenței',
    deliveryDate: 'Data livrării',
    taxPointDate: 'Data exigibilității TVA',
    currency: 'Moneda',
    vatId: 'Cod TVA',
    legalId: 'Cod de înregistrare',
    identification: 'Nr. Reg. Com.',
    legalForm: 'Informații juridice',
    lines: 'Linii',
    item: 'Denumire',
    quantity: 'Cant.',
    unit: 'U.M.',
    unitPrice: 'Preț unitar',
    vat: 'TVA',
    net: 'Valoare netă',
    vatBreakdown: 'Detalierea TVA',
    category: 'Categorie',
    rate: 'Cotă',
    taxable: 'Bază de calcul',
    tax: 'Valoare TVA',
    exemption: 'Motivul scutirii',
    lineTotal: 'Total valoare netă linii',
    allowances: 'Deduceri',
    charges: 'Taxe suplimentare',
    taxExclusive: 'Total fără TVA',
    vatTotal: 'Total TVA',
    vatInTaxCurrency: 'Total TVA în moneda contabilă',
    taxInclusive: 'Total cu TVA',
    prepaid: 'Sumă plătită',
    rounding: 'Rotunjire',
    payable: 'Total de plată',
    notes: 'Note',
    payment: 'Plată',
    paymentTerms: 'Termeni de plată',
    account: 'Cont',
    reference: 'Referință plată',
    preceding: 'Factură anterioară',
    references: 'Referințe',
    order: 'Comandă',
    contract: 'Contract',
    buyerReference: 'Referința cumpărătorului',
    contact: 'Contact',
    allowanceCharge: 'Deduceri și taxe la nivel de document',
    reason: 'Motiv',
    amount: 'Valoare',
    type: 'Tip',
    allowance: 'Deducere',
    charge: 'Taxă',
  },
} as const

const party = (title: string, value: InvoiceParty, text: (typeof labels)[Language]): SafeHtml => {
  const address = value.address
  const addressLines = [
    [address.street, address.additionalStreet].filter(Boolean).join(', '),
    [address.postalCode, address.city].filter(Boolean).join(' '),
    [address.county, address.country].filter(Boolean).join(', '),
  ].filter(Boolean)
  return html`<div class="party">
    <h3>${title}</h3>
    <div class="name">${value.name ?? '—'}</div>
    ${value.tradingName && value.tradingName !== value.name ? html`<div class="muted">${value.tradingName}</div>` : ''}
    <dl class="facts small" style="margin-top: 6px">
      ${
        value.vatId
          ? html`<dt>${text.vatId}</dt>
              <dd class="mono">${value.vatId}</dd>`
          : ''
      }
      ${
        value.legalId
          ? html`<dt>${text.legalId}</dt>
              <dd class="mono">${value.legalId}</dd>`
          : ''
      }
      ${
        value.identification
          ? html`<dt>${text.identification}</dt>
              <dd>${value.identification}</dd>`
          : ''
      }
      ${
        value.legalForm
          ? html`<dt>${text.legalForm}</dt>
              <dd>${value.legalForm}</dd>`
          : ''
      }
      ${
        addressLines.length > 0
          ? html`<dt></dt>
              <dd>${addressLines.map((line) => html`${line}<br />`)}</dd>`
          : ''
      }
      ${
        value.contactName || value.phone || value.email
          ? html`<dt>${text.contact}</dt>
              <dd>${[value.contactName, value.phone, value.email].filter(Boolean).join(' · ')}</dd>`
          : ''
      }
    </dl>
  </div>`
}

export const renderInvoice = (document: InvoiceDocument, language: Language): SafeHtml => {
  const text = labels[language]
  const rate = (value: string | undefined): string => (value === undefined ? '' : `${formatAmount(value, language)}%`)
  const currency = document.currency
  const amount = (value: string | undefined) => money(value, currency, language)
  const typeName = document.typeCode ? documentTypeNames[document.typeCode]?.[language] : undefined
  const totals: [string, string | undefined, boolean?][] = [
    [text.lineTotal, document.totals.lineExtension],
    [text.allowances, document.totals.allowanceTotal],
    [text.charges, document.totals.chargeTotal],
    [text.taxExclusive, document.totals.taxExclusive],
    [text.vatTotal, document.totals.vat],
    [text.taxInclusive, document.totals.taxInclusive],
    [text.prepaid, document.totals.prepaid],
    [text.rounding, document.totals.rounding],
  ]
  return html`<div class="invoice">
    <div class="doc-head">
      <div>
        <div class="doc-title">${typeName ?? document.syntax}</div>
        <div class="doc-number">${text.number} <strong>${document.number ?? '—'}</strong></div>
        <div class="muted small">${document.syntax}${document.typeCode ? ` · ${document.typeCode}` : ''}</div>
      </div>
      <dl class="facts">
        <dt>${text.issueDate}</dt>
        <dd>${document.issueDate ?? '—'}</dd>
        ${
          document.dueDate
            ? html`<dt>${text.dueDate}</dt>
                <dd>${document.dueDate}</dd>`
            : ''
        }
        ${
          document.deliveryDate
            ? html`<dt>${text.deliveryDate}</dt>
                <dd>${document.deliveryDate}</dd>`
            : ''
        }
        ${
          document.taxPointDate
            ? html`<dt>${text.taxPointDate}</dt>
                <dd>${document.taxPointDate}</dd>`
            : ''
        }
        <dt>${text.currency}</dt>
        <dd>${currency ?? '—'}${document.taxCurrency ? ` / ${document.taxCurrency}` : ''}</dd>
      </dl>
    </div>
    <div class="parties">${party(text.seller, document.seller, text)} ${party(text.buyer, document.buyer, text)}</div>

    ${
      document.precedingInvoices.length > 0 ||
      document.orderReference ||
      document.contractReference ||
      document.buyerReference
        ? html`<div class="notice info small">
            ${document.precedingInvoices.map(
              (reference) =>
                html`<div>
                  ${text.preceding}: <strong>${reference.number ?? '—'}</strong>${
                    reference.issueDate ? ` (${reference.issueDate})` : ''
                  }
                </div>`,
            )}
            ${document.orderReference ? html`<div>${text.order}: ${document.orderReference}</div>` : ''}
            ${document.contractReference ? html`<div>${text.contract}: ${document.contractReference}</div>` : ''}
            ${document.buyerReference ? html`<div>${text.buyerReference}: ${document.buyerReference}</div>` : ''}
          </div>`
        : ''
    }

    <table>
      <thead>
        <tr>
          <th>#</th>
          <th>${text.item}</th>
          <th class="num">${text.quantity}</th>
          <th>${text.unit}</th>
          <th class="num">${text.unitPrice}</th>
          <th class="num">${text.vat}</th>
          <th class="num">${text.net}</th>
        </tr>
      </thead>
      <tbody>
        ${document.lines.map(
          (line, index) =>
            html`<tr>
              <td class="muted">${line.id ?? index + 1}</td>
              <td>
                <div>${line.name ?? '—'}</div>
                ${line.description ? html`<div class="muted small">${line.description}</div>` : ''}
                ${line.note ? html`<div class="muted small">${line.note}</div>` : ''}
                ${line.sellerItemId ? html`<div class="muted small mono">${line.sellerItemId}</div>` : ''}
              </td>
              <td class="num">${formatAmount(line.quantity, language)}</td>
              <td class="mono">${line.unitCode ?? ''}</td>
              <td class="num">
                ${formatAmount(line.unitPrice, language)}${
                  line.baseQuantity && line.baseQuantity !== '1'
                    ? html`<div class="muted small">/ ${line.baseQuantity}</div>`
                    : ''
                }
              </td>
              <td class="num">${line.vatCategory ?? ''} ${rate(line.vatRate)}</td>
              <td class="num">${formatAmount(line.netAmount, language)}</td>
            </tr>`,
        )}
      </tbody>
    </table>

    ${
      document.allowanceCharges.length > 0
        ? html`<div class="section">
            <h3>${text.allowanceCharge}</h3>
            <table>
              <thead>
                <tr>
                  <th>${text.type}</th>
                  <th>${text.reason}</th>
                  <th class="num">${text.vat}</th>
                  <th class="num">${text.amount}</th>
                </tr>
              </thead>
              <tbody>
                ${document.allowanceCharges.map(
                  (entry) =>
                    html`<tr>
                      <td>${entry.charge ? text.charge : text.allowance}</td>
                      <td>${entry.reason ?? ''}</td>
                      <td class="num">${entry.vatCategory ?? ''} ${rate(entry.vatRate)}</td>
                      <td class="num">${amount(entry.amount)}</td>
                    </tr>`,
                )}
              </tbody>
            </table>
          </div>`
        : ''
    }

    <div class="grid grid-2 section">
      <div>
        ${
          document.vatBreakdown.length > 0
            ? html`<h3>${text.vatBreakdown}</h3>
                <table>
                  <thead>
                    <tr>
                      <th>${text.category}</th>
                      <th class="num">${text.rate}</th>
                      <th class="num">${text.taxable}</th>
                      <th class="num">${text.tax}</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${document.vatBreakdown.map(
                      (entry) =>
                        html`<tr>
                          <td>
                            ${entry.category ?? ''}
                            ${entry.exemptionReason ? html`<div class="muted small">${entry.exemptionReason}</div>` : ''}
                          </td>
                          <td class="num">${rate(entry.rate)}</td>
                          <td class="num">${amount(entry.taxableAmount)}</td>
                          <td class="num">${amount(entry.taxAmount)}</td>
                        </tr>`,
                    )}
                  </tbody>
                </table>`
            : ''
        }
      </div>
      <table class="totals">
        <tbody>
          ${totals
            .filter(([, value]) => value !== undefined)
            .map(
              ([label, value]) =>
                html`<tr>
                  <td>${label}</td>
                  <td class="num">${amount(value)}</td>
                </tr>`,
            )}
          ${
            document.totals.vatInTaxCurrency
              ? html`<tr>
                  <td>${text.vatInTaxCurrency}</td>
                  <td class="num">${money(document.totals.vatInTaxCurrency, document.taxCurrency, language)}</td>
                </tr>`
              : ''
          }
          <tr class="grand">
            <td>${text.payable}</td>
            <td class="num">${amount(document.totals.payable)}</td>
          </tr>
        </tbody>
      </table>
    </div>

    ${
      document.paymentMeans.length > 0 || document.paymentTerms
        ? html`<div class="section">
            <h3>${text.payment}</h3>
            ${document.paymentTerms ? html`<div>${text.paymentTerms}: ${document.paymentTerms}</div>` : ''}
            ${document.paymentMeans.map(
              (means) =>
                html`<div>
                  ${means.accountId ? html`${text.account}: <span class="mono">${means.accountId}</span>` : ''}
                  ${means.accountName ? html` · ${means.accountName}` : ''}
                  ${means.paymentId ? html` · ${text.reference}: ${means.paymentId}` : ''}
                  ${means.code ? html` <span class="muted small">(cod ${means.code})</span>` : ''}
                </div>`,
            )}
          </div>`
        : ''
    }
    ${
      document.notes.length > 0
        ? html`<div class="section">
            <h3>${text.notes}</h3>
            ${document.notes.map((note) => html`<div style="white-space: pre-wrap">${note}</div>`)}
          </div>`
        : ''
    }
  </div>`
}
