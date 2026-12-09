/**
 * Turns `in prelucrare` uploads into their final state once their processing
 * delay has passed: validates them, assigns the download id, posts the SPV
 * messages to the seller's and the buyer's mailboxes, and records the parties
 * as companies.
 */
import type { AnafRelay } from './anaf-relay.ts'
import type { CompanyInput, MessageTip, Store, Upload, UploadStatus } from '../store/store.ts'
import { bucharestDate } from './time.ts'
import { type InvoiceDocument, type InvoiceParty, parseInvoiceDocument } from './invoice.ts'
import { validateLocally, validateWithAnaf, type ValidationOutcome } from './validation.ts'

export interface ProcessorOptions {
  store: Store
  now: () => number
  relay: AnafRelay
  log?: (message: string) => void
}

interface MessageDraft {
  cif: string
  tip: MessageTip
  detalii: string
  /** The message that carries the upload's own download id (the one `stareMesaj` returns). */
  primary: boolean
}

const decoder = new TextDecoder()

const partyIdentifier = (party: InvoiceParty): string => party.cui ?? party.legalId ?? party.vatId ?? ''

const joinAddress = (party: InvoiceParty): string | null =>
  [party.address.street, party.address.additionalStreet].filter(Boolean).join(', ') || null

const invoiceDetalii = (upload: Upload, document: InvoiceDocument | null, emitter: string): string => {
  if (upload.autofactura) {
    // Double space and "autofactutra" are ANAF's.
    return `Factura cu id_incarcare=${upload.uploadIndex} transmisa de cif=${upload.cif}  ca autofactutra in numele cif=${emitter}`
  }
  const beneficiary = document ? partyIdentifier(document.buyer) : ''
  return `Factura cu id_incarcare=${upload.uploadIndex} emisa de cif_emitent=${emitter} pentru cif_beneficiar=${beneficiary}`
}

/** Messages an accepted invoice produces: sent for the uploader, received for a Romanian buyer. */
const acceptedInvoiceMessages = (upload: Upload, document: InvoiceDocument | null): MessageDraft[] => {
  // The emitter is the uploading CIF: `evaluate` rejects an XML whose seller (or, self-billed, buyer) differs.
  const seller = document?.seller.cui ?? upload.cif
  const detalii = invoiceDetalii(upload, document, seller)
  if (upload.autofactura) {
    // Self-billing: the buyer (the `cif` that uploaded) sent it, the seller receives it.
    return [
      { cif: upload.cif, tip: 'FACTURA TRIMISA', detalii, primary: true },
      ...(seller !== upload.cif ? [{ cif: seller, tip: 'FACTURA PRIMITA' as const, detalii, primary: false }] : []),
    ]
  }
  const drafts: MessageDraft[] = [{ cif: upload.cif, tip: 'FACTURA TRIMISA', detalii, primary: true }]
  const buyer = document?.buyer.cui
  // B2C (`uploadb2c`) invoices are not delivered; a buyer without a Romanian CUI has no SPV mailbox.
  if (upload.endpoint === 'upload' && buyer) {
    drafts.push({ cif: buyer, tip: 'FACTURA PRIMITA', detalii, primary: false })
  }
  return drafts
}

const rejectedInvoiceMessage = (upload: Upload): MessageDraft => ({
  cif: upload.cif,
  tip: 'ERORI FACTURA',
  detalii: upload.autofactura
    ? `Erori de validare identificate la factura de tip declarat=AUTOFACTURA, transmisa cu id_incarcare=${upload.uploadIndex}`
    : `Erori de validare identificate la factura transmisa cu id_incarcare=${upload.uploadIndex}`,
  primary: true,
})

/** The invoice a buyer reply (`standard=RASP`) refers to. */
const raspReference = (xml: string): { referencedIndex: string | null; message: string | null } => ({
  referencedIndex: /index_incarcare\s*=\s*"(\d+)"/.exec(xml)?.[1] ?? null,
  message: /message\s*=\s*"([^"]*)"/.exec(xml)?.[1] ?? null,
})

const duplicateError = (duplicate: { uploadIndex: string; uploadedAt: number }): string =>
  `Factura a mai fost transmisa anterior cu index=${duplicate.uploadIndex} si data incarcare=${bucharestDate(duplicate.uploadedAt)}`

/** Everything decided about an upload; written in one transaction by `commit`. */
interface Verdict {
  status: UploadStatus
  outcome: ValidationOutcome
  document: InvoiceDocument | null
  drafts: MessageDraft[]
}

const rejected = (upload: Upload, document: InvoiceDocument | null, errors: string[], validator: string): Verdict => ({
  status: 'nok',
  outcome: { ok: false, errors, validator },
  document,
  drafts: [rejectedInvoiceMessage(upload)],
})

/** Sorts numeric id strings (upload indexes exceed Number's safe range in real ANAF). */
const byIndex = (left: string, right: string): number =>
  left.length - right.length || (left < right ? -1 : left > right ? 1 : 0)

export const createProcessor = ({ store, now, relay, log = () => {} }: ProcessorOptions) => {
  const inFlight = new Set<string>()
  let timer: NodeJS.Timeout | null = null

  const validate = async (upload: Upload, document: InvoiceDocument | null): Promise<ValidationOutcome> => {
    const settings = store.settings.get()
    if (settings.validation === 'none') return { ok: true, errors: [], validator: 'none (accept all)' }
    const localInput = { document, b2c: upload.endpoint === 'uploadb2c' }
    if (settings.validation === 'anaf') {
      const remote = await validateWithAnaf(relay, upload.xml, document)
      if (remote) return remote
      const errors = validateLocally(localInput)
      log(`ANAF validator unavailable for upload ${upload.uploadIndex}; used local checks`)
      return { ok: errors.length === 0, errors, validator: 'local checks (ANAF validator unavailable)' }
    }
    const errors = validateLocally(localInput)
    return { ok: errors.length === 0, errors, validator: 'local checks' }
  }

  const evaluateRasp = (upload: Upload, xml: string): Verdict => {
    const { referencedIndex, message } = raspReference(xml)
    const referenced = referencedIndex ? store.uploads.get(referencedIndex) : undefined
    if (!referenced || referenced.status !== 'ok') {
      return rejected(
        upload,
        null,
        [
          `[anaf-sim] The buyer message refers to index_incarcare=${referencedIndex ?? '?'}, which is not an accepted invoice.`,
        ],
        'local checks',
      )
    }
    if (referenced.buyerCui !== upload.cif || referenced.endpoint !== 'upload') {
      return rejected(
        upload,
        null,
        [
          `[anaf-sim] Only the buyer of invoice ${referenced.uploadIndex} can reply to it; cif=${upload.cif} is not its buyer.`,
        ],
        'local checks',
      )
    }
    const detalii = `Mesaj cumparator cu id_incarcare=${upload.uploadIndex} pentru factura cu id_incarcare=${referenced.uploadIndex}${message ? `: ${message}` : ''}`
    return {
      status: 'ok',
      outcome: { ok: true, errors: [], validator: 'none (buyer message)' },
      document: null,
      drafts: [
        { cif: upload.cif, tip: 'MESAJ CUMPARATOR TRANSMIS', detalii, primary: true },
        { cif: referenced.cif, tip: 'MESAJ CUMPARATOR PRIMIT', detalii, primary: false },
      ],
    }
  }

  /** Decides the outcome; may call ANAF's validator. Writes nothing. */
  const evaluate = async (upload: Upload): Promise<Verdict> => {
    const xml = decoder.decode(upload.xml)
    if (upload.forcedOutcome === 'xml-errors') {
      return {
        status: 'XML cu erori nepreluat de sistem',
        outcome: { ok: false, errors: [], validator: 'fault' },
        document: null,
        drafts: [],
      }
    }
    if (upload.standard === 'RASP') return evaluateRasp(upload, xml)
    const document = parseInvoiceDocument(xml)
    if (upload.forcedOutcome === 'nok') {
      return rejected(
        upload,
        document,
        ['[anaf-sim] Rejected on purpose: a "nok" fault was armed in the console.'],
        'fault',
      )
    }
    // The uploader may only issue invoices as itself (or, self-billed, as the buyer).
    const transmitter = upload.autofactura ? document?.buyer.cui : document?.seller.cui
    if (transmitter && transmitter !== upload.cif) {
      return rejected(
        upload,
        document,
        [
          upload.autofactura
            ? `[anaf-sim] Self-billed upload for cif=${upload.cif}, but the buyer in the XML is ${transmitter}.`
            : `[anaf-sim] Upload for cif=${upload.cif}, but the seller in the XML is ${transmitter}.`,
        ],
        'local checks',
      )
    }
    const duplicate = findDuplicate(upload, document)
    if (duplicate) return rejected(upload, document, [duplicateError(duplicate)], 'duplicate check')
    const outcome = await validate(upload, document)
    return outcome.ok
      ? { status: 'ok', outcome, document, drafts: acceptedInvoiceMessages(upload, document) }
      : rejected(upload, document, outcome.errors, outcome.validator)
  }

  const findDuplicate = (upload: Upload, document: InvoiceDocument | null) =>
    store.settings.get().rejectDuplicates && document?.seller.cui && document.number && document.issueDate
      ? store.uploads.findAcceptedDuplicate(
          document.seller.cui,
          document.number,
          document.issueDate,
          upload.uploadIndex,
        )
      : undefined

  /** Records the invoice's parties; companies from the config or the console are never overwritten. */
  const recordParties = (document: InvoiceDocument, at: number): void => {
    for (const [party, isSeller] of [
      [document.seller, true],
      [document.buyer, false],
    ] as const) {
      if (!party.cui) continue
      const existing = store.companies.get(party.cui)
      if (existing && existing.source !== 'invoice') continue
      const input: CompanyInput = {
        cui: party.cui,
        name: party.name ?? existing?.name ?? `CUI ${party.cui}`,
        vatPayer: party.vatId?.toUpperCase().startsWith('RO') ?? existing?.vatPayer ?? false,
        registrationNumber: party.identification ?? existing?.registrationNumber ?? null,
        address: joinAddress(party) ?? existing?.address ?? null,
        city: party.address.city ?? existing?.city ?? null,
        county: party.address.county ?? existing?.county ?? null,
        postalCode: party.address.postalCode ?? existing?.postalCode ?? null,
        country: party.address.country ?? existing?.country ?? 'RO',
        iban:
          (isSeller ? document.paymentMeans.find((means) => means.accountId)?.accountId : undefined) ??
          existing?.iban ??
          null,
        source: 'invoice',
      }
      store.companies.upsert(input, at)
    }
  }

  /**
   * Writes a verdict in one transaction. Synchronous, so commits never
   * interleave: the duplicate check is repeated here, against everything
   * committed so far, and an upload deleted meanwhile (console Reset) is skipped.
   */
  const commit = (uploadIndex: string, decided: Verdict): UploadStatus | null =>
    store.database.transaction(() => {
      const upload = store.uploads.get(uploadIndex)
      if (!upload || upload.status !== 'in prelucrare') return null
      let verdict = decided
      if (verdict.status === 'ok' && upload.standard !== 'RASP') {
        const duplicate = findDuplicate(upload, verdict.document)
        if (duplicate) verdict = rejected(upload, verdict.document, [duplicateError(duplicate)], 'duplicate check')
      }
      const processedAt = now()
      const downloadId = verdict.drafts.length > 0 ? store.nextId('download') : null
      for (const draft of verdict.drafts) {
        store.messages.insert({
          id: draft.primary && downloadId ? downloadId : store.nextId('download'),
          cif: draft.cif,
          tip: draft.tip,
          uploadIndex,
          detalii: draft.detalii,
          createdAt: processedAt,
        })
      }
      const { document } = verdict
      store.uploads.complete(uploadIndex, {
        status: verdict.status,
        processedAt,
        validator: verdict.outcome.validator,
        errors: verdict.outcome.errors,
        downloadId,
        document: document ? JSON.stringify(document) : null,
        sellerCui: document?.seller.cui ?? null,
        buyerCui: document?.buyer.cui ?? null,
        invoiceNumber: document?.number ?? null,
        issueDate: document?.issueDate ?? null,
        currency: document?.currency ?? null,
        payableAmount: document?.totals.payable ?? null,
        typeCode: document?.typeCode ?? null,
      })
      // Only accepted invoices teach us companies — a rejected one may carry a mistyped CUI.
      if (document && verdict.status === 'ok') recordParties(document, processedAt)
      return verdict.status
    })

  /**
   * Processes every upload whose delay has passed. Validations run in
   * parallel; results are committed one at a time in upload order, so of two
   * copies of an invoice the earlier upload is the one accepted.
   */
  const settleDue = async (): Promise<void> => {
    const due = store.uploads
      .due(now())
      .filter((upload) => !inFlight.has(upload.uploadIndex))
      .sort((left, right) => byIndex(left.uploadIndex, right.uploadIndex))
    for (const upload of due) inFlight.add(upload.uploadIndex)
    const pending = due.map((summary) => {
      const upload = store.uploads.get(summary.uploadIndex)
      return {
        uploadIndex: summary.uploadIndex,
        // Handled at once: a later evaluation may fail while an earlier one is still awaited.
        verdict: upload
          ? evaluate(upload).catch((error: unknown) => {
              log(`evaluating upload ${summary.uploadIndex} failed: ${String(error)}`)
              return null
            })
          : Promise.resolve(null),
      }
    })
    for (const { uploadIndex, verdict } of pending) {
      try {
        const decided = await verdict
        const status = decided ? commit(uploadIndex, decided) : null
        if (status) log(`upload ${uploadIndex} → ${status}`)
      } catch (error) {
        log(`processing upload ${uploadIndex} failed: ${String(error)}`)
      } finally {
        inFlight.delete(uploadIndex)
      }
    }
  }

  return {
    settleDue,
    start: (intervalMs = 500): void => {
      timer ??= setInterval(() => void settleDue(), intervalMs)
    },
    stop: (): void => {
      if (timer) clearInterval(timer)
      timer = null
    },
  }
}

export type Processor = ReturnType<typeof createProcessor>
