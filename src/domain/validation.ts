/**
 * Decides whether a processed upload ends `ok` or `nok`.
 *
 * `anaf` mode sends the XML to ANAF's real public validator — the same
 * schematron real uploads go through — so rejections carry ANAF's own
 * messages. Local checks (the fallback, and `local` mode) cover only what the
 * simulator must know to route the invoice; their messages say `[anaf-sim]`
 * so they are never mistaken for ANAF's texts.
 */
import type { AnafRelay } from './anaf-relay.ts'
import { hasValidCuiChecksum } from './cui.ts'
import type { InvoiceDocument } from './invoice.ts'

export interface ValidationOutcome {
  ok: boolean
  errors: string[]
  /** Which check decided: shown in the console. */
  validator: string
}

interface RemoteResponse {
  stare?: string
  Messages?: { message?: string }[]
}

/** ANAF's public validator; null when it gave no verdict (offline, throttled, WAF page, its own technical error). */
export const validateWithAnaf = async (
  relay: AnafRelay,
  xml: Uint8Array,
  document: InvoiceDocument | null,
): Promise<ValidationOutcome | null> => {
  const standard = document?.syntax === 'UBL CreditNote' ? 'FCN' : 'FACT1'
  const response = await relay.post(`/prod/FCTEL/rest/validare/${standard}`, xml)
  if (typeof response === 'string' || !response.ok) return null
  let payload: RemoteResponse
  try {
    // ANAF labels this JSON as text/plain.
    payload = JSON.parse(await response.text()) as RemoteResponse
  } catch {
    return null
  }
  if (payload.stare === 'ok') return { ok: true, errors: [], validator: `ANAF validator (validare/${standard})` }
  if (payload.stare === 'nok') {
    const errors = (payload.Messages ?? []).map((entry) => entry.message ?? '').filter(Boolean)
    // A technical failure of the validator itself is not a verdict on the invoice.
    if (errors.some((error) => error.startsWith('A aparut o eroare tehnica'))) return null
    return { ok: false, errors, validator: `ANAF validator (validare/${standard})` }
  }
  return null
}

export interface LocalValidationInput {
  document: InvoiceDocument | null
  b2c: boolean
}

/** Structural checks the simulator can make on its own. */
export const validateLocally = ({ document, b2c }: LocalValidationInput): string[] => {
  if (!document) {
    return ['[anaf-sim] The file is not a UBL Invoice, UBL CreditNote or CII CrossIndustryInvoice document.']
  }
  const errors: string[] = []
  const required: [string | undefined, string][] = [
    [document.number, 'invoice number (BT-1)'],
    [document.issueDate, 'issue date (BT-2)'],
    [document.typeCode, 'invoice type code (BT-3)'],
    [document.currency, 'invoice currency code (BT-5)'],
    [document.totals.payable, 'amount due for payment (BT-115)'],
    [document.seller.name, 'seller name (BT-27)'],
  ]
  for (const [value, label] of required) {
    if (!value) errors.push(`[anaf-sim] Missing ${label}.`)
  }
  const sellerCui = document.seller.cui
  if (!sellerCui) {
    errors.push('[anaf-sim] The seller has no Romanian CUI (BT-31 / BT-30).')
  } else if (!hasValidCuiChecksum(sellerCui)) {
    errors.push(`[anaf-sim] Seller CUI ${sellerCui} fails the CUI checksum.`)
  }
  const buyerCui = document.buyer.cui
  if (buyerCui && !hasValidCuiChecksum(buyerCui)) {
    errors.push(`[anaf-sim] Buyer CUI ${buyerCui} fails the CUI checksum.`)
  }
  if (!b2c && !buyerCui && !document.buyer.legalId && !document.buyer.vatId) {
    errors.push('[anaf-sim] The buyer has no identifier (BT-46 / BT-47 / BT-48).')
  }
  return errors
}
