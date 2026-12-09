/**
 * Reads an uploaded e-Factura document (UBL Invoice, UBL CreditNote or CII)
 * into a flat structure for message routing and display. Amounts stay the
 * decimal strings the XML carries — nothing is recomputed.
 */
import { XMLParser } from 'fast-xml-parser'
import { SyntaxValidator } from 'fast-xml-validator'

import { normalizeCui } from './cui.ts'

export interface PartyAddress {
  street?: string
  additionalStreet?: string
  city?: string
  county?: string
  postalCode?: string
  country?: string
}

export interface InvoiceParty {
  name?: string
  tradingName?: string
  /** Bare numeric Romanian CUI, when the party has one. */
  cui?: string
  /** `PartyTaxScheme/CompanyID`, verbatim (e.g. `RO12345674`). */
  vatId?: string
  /** `PartyLegalEntity/CompanyID`, verbatim (a CUI, a CNP, a foreign id…). */
  legalId?: string
  /** `PartyIdentification/ID` — RO invoices usually carry the Trade Registry number (J-number) here. */
  identification?: string
  /** `PartyLegalEntity/CompanyLegalForm` — share capital and other legal info. */
  legalForm?: string
  address: PartyAddress
  contactName?: string
  phone?: string
  email?: string
}

export interface InvoiceLine {
  id?: string
  name?: string
  description?: string
  sellerItemId?: string
  quantity?: string
  unitCode?: string
  unitPrice?: string
  baseQuantity?: string
  netAmount?: string
  vatCategory?: string
  vatRate?: string
  note?: string
}

export interface AllowanceCharge {
  charge: boolean
  reason?: string
  amount?: string
  vatCategory?: string
  vatRate?: string
}

export interface VatBreakdownEntry {
  category?: string
  rate?: string
  taxableAmount?: string
  taxAmount?: string
  exemptionReason?: string
}

export interface PaymentMeans {
  code?: string
  paymentId?: string
  accountId?: string
  accountName?: string
}

export interface InvoiceDocument {
  syntax: 'UBL Invoice' | 'UBL CreditNote' | 'CII'
  customizationId?: string
  number?: string
  issueDate?: string
  dueDate?: string
  typeCode?: string
  currency?: string
  taxCurrency?: string
  taxPointDate?: string
  deliveryDate?: string
  notes: string[]
  buyerReference?: string
  orderReference?: string
  contractReference?: string
  precedingInvoices: { number?: string; issueDate?: string }[]
  paymentTerms?: string
  paymentMeans: PaymentMeans[]
  seller: InvoiceParty
  buyer: InvoiceParty
  lines: InvoiceLine[]
  allowanceCharges: AllowanceCharge[]
  vatBreakdown: VatBreakdownEntry[]
  totals: {
    lineExtension?: string
    taxExclusive?: string
    taxInclusive?: string
    allowanceTotal?: string
    chargeTotal?: string
    prepaid?: string
    rounding?: string
    payable?: string
    vat?: string
    vatInTaxCurrency?: string
  }
}

const ARRAY_TAGS = new Set([
  'InvoiceLine',
  'CreditNoteLine',
  'TaxTotal',
  'TaxSubtotal',
  'AllowanceCharge',
  'PaymentMeans',
  'Note',
  'BillingReference',
  'PartyTaxScheme',
  'Description',
  'IncludedSupplyChainTradeLineItem',
  'ApplicableTradeTax',
  'IncludedNote',
  'SpecifiedTaxRegistration',
  'SpecifiedTradeSettlementPaymentMeans',
  'InvoiceReferencedDocument',
  'TaxTotalAmount',
])

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  removeNSPrefix: true,
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: true,
  isArray: (tagName) => ARRAY_TAGS.has(tagName),
})

type Node = Record<string, unknown>

const asNode = (value: unknown): Node | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Node) : undefined

const asNodes = (value: unknown): Node[] =>
  (Array.isArray(value) ? value : value === undefined ? [] : [value]).flatMap((item): Node[] => {
    const node = asNode(item)
    return node ? [node] : []
  })

/** Text content of an element that may also carry attributes. */
const textOf = (value: unknown): string | undefined => {
  if (Array.isArray(value)) return textOf(value[0])
  if (typeof value === 'string') return value || undefined
  if (typeof value === 'number') return String(value)
  const node = asNode(value)
  if (!node) return undefined
  const content = node['#text']
  return typeof content === 'string' || typeof content === 'number' ? String(content) || undefined : undefined
}

const attributeOf = (value: unknown, name: string): string | undefined => {
  const node = asNode(Array.isArray(value) ? value[0] : value)
  const attribute = node?.[`@_${name}`]
  return typeof attribute === 'string' ? attribute : undefined
}

/** Walks a path of element names; arrays take their first item. */
const at = (value: unknown, ...path: string[]): unknown => {
  let current: unknown = value
  for (const step of path) {
    const node = asNode(Array.isArray(current) ? current[0] : current)
    if (!node) return undefined
    current = node[step]
  }
  return current
}

const textAt = (value: unknown, ...path: string[]): string | undefined => textOf(at(value, ...path))

/** First CUI among candidate identifiers (VAT id with RO prefix, then the legal id). */
const romanianCui = (...candidates: (string | undefined)[]): string | undefined => {
  for (const candidate of candidates) {
    if (!candidate) continue
    const compact = candidate.replace(/\s+/g, '').toUpperCase()
    if (/^[A-Z]{2}/.test(compact) && !compact.startsWith('RO')) continue
    const cui = normalizeCui(compact)
    if (cui) return cui
  }
  return undefined
}

const ublParty = (party: unknown): InvoiceParty => {
  const taxSchemes = asNodes(at(party, 'PartyTaxScheme'))
  const vatScheme =
    taxSchemes.find((scheme) => textAt(scheme, 'TaxScheme', 'ID')?.toUpperCase() === 'VAT') ?? taxSchemes[0]
  const vatId = textAt(vatScheme, 'CompanyID')
  const legalId = textAt(party, 'PartyLegalEntity', 'CompanyID')
  const address = at(party, 'PostalAddress')
  return {
    name: textAt(party, 'PartyLegalEntity', 'RegistrationName') ?? textAt(party, 'PartyName', 'Name'),
    tradingName: textAt(party, 'PartyName', 'Name'),
    cui: romanianCui(vatId, legalId),
    vatId,
    legalId,
    identification: textAt(party, 'PartyIdentification', 'ID'),
    legalForm: textAt(party, 'PartyLegalEntity', 'CompanyLegalForm'),
    address: {
      street: textAt(address, 'StreetName'),
      additionalStreet: textAt(address, 'AdditionalStreetName'),
      city: textAt(address, 'CityName'),
      county: textAt(address, 'CountrySubentity'),
      postalCode: textAt(address, 'PostalZone'),
      country: textAt(address, 'Country', 'IdentificationCode'),
    },
    contactName: textAt(party, 'Contact', 'Name'),
    phone: textAt(party, 'Contact', 'Telephone'),
    email: textAt(party, 'Contact', 'ElectronicMail'),
  }
}

const ublVatBreakdown = (taxTotal: Node | undefined): VatBreakdownEntry[] =>
  asNodes(taxTotal?.TaxSubtotal).map((subtotal) => ({
    taxableAmount: textAt(subtotal, 'TaxableAmount'),
    taxAmount: textAt(subtotal, 'TaxAmount'),
    category: textAt(subtotal, 'TaxCategory', 'ID'),
    rate: textAt(subtotal, 'TaxCategory', 'Percent'),
    exemptionReason:
      textAt(subtotal, 'TaxCategory', 'TaxExemptionReason') ??
      textAt(subtotal, 'TaxCategory', 'TaxExemptionReasonCode'),
  }))

const parseUbl = (root: Node, syntax: 'UBL Invoice' | 'UBL CreditNote'): InvoiceDocument => {
  const isCreditNote = syntax === 'UBL CreditNote'
  const currency = textAt(root, 'DocumentCurrencyCode')
  const taxCurrency = textAt(root, 'TaxCurrencyCode')
  const taxTotals = asNodes(root.TaxTotal)
  const documentTaxTotal =
    taxTotals.find((total) => attributeOf(total.TaxAmount, 'currencyID') === currency) ?? taxTotals[0]
  const taxCurrencyTotal = taxCurrency
    ? taxTotals.find((total) => attributeOf(total.TaxAmount, 'currencyID') === taxCurrency)
    : undefined
  const monetary = at(root, 'LegalMonetaryTotal')
  const lineNodes = asNodes(isCreditNote ? root.CreditNoteLine : root.InvoiceLine)
  return {
    syntax,
    customizationId: textAt(root, 'CustomizationID'),
    number: textAt(root, 'ID'),
    issueDate: textAt(root, 'IssueDate'),
    dueDate: textAt(root, 'DueDate') ?? textAt(root, 'PaymentMeans', 'PaymentDueDate'),
    typeCode: textAt(root, isCreditNote ? 'CreditNoteTypeCode' : 'InvoiceTypeCode'),
    currency,
    taxCurrency,
    taxPointDate: textAt(root, 'TaxPointDate'),
    deliveryDate: textAt(root, 'Delivery', 'ActualDeliveryDate'),
    notes: (Array.isArray(root.Note) ? root.Note : []).map(textOf).filter((note): note is string => Boolean(note)),
    buyerReference: textAt(root, 'BuyerReference'),
    orderReference: textAt(root, 'OrderReference', 'ID'),
    contractReference: textAt(root, 'ContractDocumentReference', 'ID'),
    precedingInvoices: asNodes(root.BillingReference).map((reference) => ({
      number: textAt(reference, 'InvoiceDocumentReference', 'ID'),
      issueDate: textAt(reference, 'InvoiceDocumentReference', 'IssueDate'),
    })),
    paymentTerms: textAt(root, 'PaymentTerms', 'Note'),
    paymentMeans: asNodes(root.PaymentMeans).map((means) => ({
      code: textAt(means, 'PaymentMeansCode'),
      paymentId: textAt(means, 'PaymentID'),
      accountId: textAt(means, 'PayeeFinancialAccount', 'ID'),
      accountName: textAt(means, 'PayeeFinancialAccount', 'Name'),
    })),
    seller: ublParty(at(root, 'AccountingSupplierParty', 'Party')),
    buyer: ublParty(at(root, 'AccountingCustomerParty', 'Party')),
    lines: lineNodes.map((line) => {
      const quantity = at(line, isCreditNote ? 'CreditedQuantity' : 'InvoicedQuantity')
      return {
        id: textAt(line, 'ID'),
        name: textAt(line, 'Item', 'Name'),
        description: textAt(line, 'Item', 'Description'),
        sellerItemId: textAt(line, 'Item', 'SellersItemIdentification', 'ID'),
        quantity: textOf(quantity),
        unitCode: attributeOf(quantity, 'unitCode'),
        unitPrice: textAt(line, 'Price', 'PriceAmount'),
        baseQuantity: textAt(line, 'Price', 'BaseQuantity'),
        netAmount: textAt(line, 'LineExtensionAmount'),
        vatCategory: textAt(line, 'Item', 'ClassifiedTaxCategory', 'ID'),
        vatRate: textAt(line, 'Item', 'ClassifiedTaxCategory', 'Percent'),
        note: textAt(line, 'Note'),
      }
    }),
    allowanceCharges: asNodes(root.AllowanceCharge).map((entry) => ({
      charge: textAt(entry, 'ChargeIndicator') === 'true',
      reason: textAt(entry, 'AllowanceChargeReason'),
      amount: textAt(entry, 'Amount'),
      vatCategory: textAt(entry, 'TaxCategory', 'ID'),
      vatRate: textAt(entry, 'TaxCategory', 'Percent'),
    })),
    vatBreakdown: ublVatBreakdown(documentTaxTotal),
    totals: {
      lineExtension: textAt(monetary, 'LineExtensionAmount'),
      taxExclusive: textAt(monetary, 'TaxExclusiveAmount'),
      taxInclusive: textAt(monetary, 'TaxInclusiveAmount'),
      allowanceTotal: textAt(monetary, 'AllowanceTotalAmount'),
      chargeTotal: textAt(monetary, 'ChargeTotalAmount'),
      prepaid: textAt(monetary, 'PrepaidAmount'),
      rounding: textAt(monetary, 'PayableRoundingAmount'),
      payable: textAt(monetary, 'PayableAmount'),
      vat: textAt(documentTaxTotal, 'TaxAmount'),
      vatInTaxCurrency: textAt(taxCurrencyTotal, 'TaxAmount'),
    },
  }
}

/** CII dates are `yyyyMMdd` (format 102); show them as `yyyy-MM-dd`. */
const ciiDate = (value: string | undefined): string | undefined =>
  value && /^\d{8}$/.test(value) ? `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}` : value

const ciiParty = (party: unknown): InvoiceParty => {
  const registrations = asNodes(at(party, 'SpecifiedTaxRegistration'))
  const vatId = textOf(
    registrations.find((registration) => attributeOf(registration.ID, 'schemeID') === 'VA')?.ID ?? registrations[0]?.ID,
  )
  const legalId = textAt(party, 'SpecifiedLegalOrganization', 'ID')
  const address = at(party, 'PostalTradeAddress')
  return {
    name: textAt(party, 'Name'),
    cui: romanianCui(vatId, legalId),
    vatId,
    legalId,
    address: {
      street: textAt(address, 'LineOne'),
      additionalStreet: textAt(address, 'LineTwo'),
      city: textAt(address, 'CityName'),
      county: textAt(address, 'CountrySubDivisionName'),
      postalCode: textAt(address, 'PostcodeCode'),
      country: textAt(address, 'CountryID'),
    },
    contactName: textAt(party, 'DefinedTradeContact', 'PersonName'),
    phone: textAt(party, 'DefinedTradeContact', 'TelephoneUniversalCommunication', 'CompleteNumber'),
    email: textAt(party, 'DefinedTradeContact', 'EmailURIUniversalCommunication', 'URIID'),
  }
}

const parseCii = (root: Node): InvoiceDocument => {
  const document = at(root, 'ExchangedDocument')
  const transaction = at(root, 'SupplyChainTradeTransaction')
  const agreement = at(transaction, 'ApplicableHeaderTradeAgreement')
  const settlement = at(transaction, 'ApplicableHeaderTradeSettlement')
  const summation = at(settlement, 'SpecifiedTradeSettlementHeaderMonetarySummation')
  const currency = textAt(settlement, 'InvoiceCurrencyCode')
  const taxTotals = asNodes(at(summation, 'TaxTotalAmount'))
  return {
    syntax: 'CII',
    customizationId: textAt(root, 'ExchangedDocumentContext', 'GuidelineSpecifiedDocumentContextParameter', 'ID'),
    number: textAt(document, 'ID'),
    issueDate: ciiDate(textAt(document, 'IssueDateTime', 'DateTimeString')),
    dueDate: ciiDate(textAt(settlement, 'SpecifiedTradePaymentTerms', 'DueDateDateTime', 'DateTimeString')),
    typeCode: textAt(document, 'TypeCode'),
    currency,
    taxCurrency: textAt(settlement, 'TaxCurrencyCode'),
    deliveryDate: ciiDate(
      textAt(
        transaction,
        'ApplicableHeaderTradeDelivery',
        'ActualDeliverySupplyChainEvent',
        'OccurrenceDateTime',
        'DateTimeString',
      ),
    ),
    notes: asNodes(at(document, 'IncludedNote'))
      .map((note) => textAt(note, 'Content'))
      .filter((note): note is string => Boolean(note)),
    buyerReference: textAt(agreement, 'BuyerReference'),
    orderReference: textAt(agreement, 'BuyerOrderReferencedDocument', 'IssuerAssignedID'),
    contractReference: textAt(agreement, 'ContractReferencedDocument', 'IssuerAssignedID'),
    precedingInvoices: asNodes(at(settlement, 'InvoiceReferencedDocument')).map((reference) => ({
      number: textAt(reference, 'IssuerAssignedID'),
      issueDate: ciiDate(textAt(reference, 'FormattedIssueDateTime', 'DateTimeString')),
    })),
    paymentTerms: textAt(settlement, 'SpecifiedTradePaymentTerms', 'Description'),
    paymentMeans: asNodes(at(settlement, 'SpecifiedTradeSettlementPaymentMeans')).map((means) => ({
      code: textAt(means, 'TypeCode'),
      paymentId: textAt(settlement, 'PaymentReference'),
      accountId: textAt(means, 'PayeePartyCreditorFinancialAccount', 'IBANID'),
      accountName: textAt(means, 'PayeePartyCreditorFinancialAccount', 'AccountName'),
    })),
    seller: ciiParty(at(agreement, 'SellerTradeParty')),
    buyer: ciiParty(at(agreement, 'BuyerTradeParty')),
    lines: asNodes(at(transaction, 'IncludedSupplyChainTradeLineItem')).map((line) => {
      const quantity = at(line, 'SpecifiedLineTradeDelivery', 'BilledQuantity')
      const lineTax = at(line, 'SpecifiedLineTradeSettlement', 'ApplicableTradeTax')
      return {
        id: textAt(line, 'AssociatedDocumentLineDocument', 'LineID'),
        name: textAt(line, 'SpecifiedTradeProduct', 'Name'),
        description: textAt(line, 'SpecifiedTradeProduct', 'Description'),
        sellerItemId: textAt(line, 'SpecifiedTradeProduct', 'SellerAssignedID'),
        quantity: textOf(quantity),
        unitCode: attributeOf(quantity, 'unitCode'),
        unitPrice: textAt(line, 'SpecifiedLineTradeAgreement', 'NetPriceProductTradePrice', 'ChargeAmount'),
        baseQuantity: textAt(line, 'SpecifiedLineTradeAgreement', 'NetPriceProductTradePrice', 'BasisQuantity'),
        netAmount: textAt(
          line,
          'SpecifiedLineTradeSettlement',
          'SpecifiedTradeSettlementLineMonetarySummation',
          'LineTotalAmount',
        ),
        vatCategory: textAt(lineTax, 'CategoryCode'),
        vatRate: textAt(lineTax, 'RateApplicablePercent'),
      }
    }),
    allowanceCharges: [],
    vatBreakdown: asNodes(at(settlement, 'ApplicableTradeTax')).map((tax) => ({
      taxableAmount: textAt(tax, 'BasisAmount'),
      taxAmount: textAt(tax, 'CalculatedAmount'),
      category: textAt(tax, 'CategoryCode'),
      rate: textAt(tax, 'RateApplicablePercent'),
      exemptionReason: textAt(tax, 'ExemptionReason'),
    })),
    totals: {
      lineExtension: textAt(summation, 'LineTotalAmount'),
      taxExclusive: textAt(summation, 'TaxBasisTotalAmount'),
      taxInclusive: textAt(summation, 'GrandTotalAmount'),
      allowanceTotal: textAt(summation, 'AllowanceTotalAmount'),
      chargeTotal: textAt(summation, 'ChargeTotalAmount'),
      prepaid: textAt(summation, 'TotalPrepaidAmount'),
      rounding: textAt(summation, 'RoundingAmount'),
      payable: textAt(summation, 'DuePayableAmount'),
      vat: textOf(taxTotals.find((total) => attributeOf(total, 'currencyID') === currency) ?? taxTotals[0]),
    },
  }
}

/** The root element's local name, or null when the bytes are not well-formed XML. */
export const rootElementName = (xml: string): string | null => {
  try {
    const parsed = parser.parse(xml) as Node
    return Object.keys(parsed).find((key) => !key.startsWith('?') && !key.startsWith('#')) ?? null
  } catch {
    return null
  }
}

export interface WellFormednessError {
  line: number
  column: number
  message: string
}

/** fast-xml-validator's well-formedness check, reduced to what ANAF's SAX message needs. */
const syntaxValidator = new SyntaxValidator()

export const checkWellFormed = (xml: string): WellFormednessError | null => {
  try {
    syntaxValidator.validate(xml)
    return null
  } catch (error) {
    // The package's types declare a ValidationError class its ESM build does not export, so duck-type it.
    const failure = error as { line?: unknown; col?: unknown; message?: unknown }
    if (typeof failure.line === 'number' && typeof failure.col === 'number') {
      return { line: failure.line, column: failure.col, message: String(failure.message) }
    }
    throw error
  }
}

export const parseInvoiceDocument = (xml: string): InvoiceDocument | null => {
  let parsed: Node
  try {
    parsed = parser.parse(xml) as Node
  } catch {
    return null
  }
  const invoice = asNode(parsed.Invoice)
  if (invoice) return parseUbl(invoice, 'UBL Invoice')
  const creditNote = asNode(parsed.CreditNote)
  if (creditNote) return parseUbl(creditNote, 'UBL CreditNote')
  const cii = asNode(parsed.CrossIndustryInvoice)
  if (cii) return parseCii(cii)
  return null
}

/** UNTDID 1001 codes e-Factura uses, for display. */
export const documentTypeNames: Record<string, { en: string; ro: string }> = {
  '380': { en: 'Commercial invoice', ro: 'Factură' },
  '381': { en: 'Credit note', ro: 'Notă de creditare' },
  '384': { en: 'Corrected invoice', ro: 'Factură corectată' },
  '389': { en: 'Self-billed invoice', ro: 'Autofactură' },
  '751': { en: 'Invoice information for accounting purposes', ro: 'Factură — informații în scopuri contabile' },
}
