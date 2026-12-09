/**
 * The protected e-Factura REST API: `{prod|test}/FCTEL/rest/…` on api.anaf.ro.
 */
import { Hono } from 'hono'

import { buildArchive, buildErrorXml } from '../../domain/archive.ts'
import { isNumericParameter } from '../../domain/cui.ts'
import { uploadFaults } from '../../domain/faults.ts'
import { checkWellFormed, rootElementName } from '../../domain/invoice.ts'
import { DAY_MS, anafDateTime, anafStamp } from '../../domain/time.ts'
import type { Message, MessageTip, Upload } from '../../store/store.ts'
import { contentDisposition } from '../content-disposition.ts'
import type { AppContext, AppEnv } from '../context.ts'
import { requireAccessToken, withinDailyLimit } from './middleware.ts'
import {
  badRequest,
  downloadError,
  limits,
  listError,
  statusAnswer,
  statusError,
  texts,
  uploadAccepted,
  uploadRejected,
} from './responses.ts'

const MAX_UPLOAD_BYTES = 10 * 1024 * 1024
const RETENTION_MS = 60 * DAY_MS

/** What a proxy in front of ANAF answers when the backend's reply is lost. */
const BAD_GATEWAY_PAGE =
  '<html><head><title>502 Bad Gateway</title></head><body><center><h1>502 Bad Gateway</h1></center></body></html>\n'

const ROOT_FOR_STANDARD: Record<Upload['standard'], string> = {
  UBL: 'Invoice',
  CN: 'CreditNote',
  CII: 'CrossIndustryInvoice',
  RASP: 'header',
}

const FILTER_TIPS: Record<string, readonly MessageTip[]> = {
  E: ['ERORI FACTURA'],
  T: ['FACTURA TRIMISA'],
  P: ['FACTURA PRIMITA'],
  R: ['MESAJ CUMPARATOR PRIMIT', 'MESAJ CUMPARATOR TRANSMIS'],
}

const isStandard = (value: string): value is Upload['standard'] => Object.hasOwn(ROOT_FOR_STANDARD, value)

/** Where the root start tag ends, for the SAX-style "unknown root" message. */
const rootTagPosition = (xml: string): { line: number; column: number } => {
  const match = /<(?![?!])[^>]*>/.exec(xml)
  const end = match ? match.index + match[0].length : 0
  const before = xml.slice(0, end)
  const line = before.split('\n').length
  return { line, column: end - before.lastIndexOf('\n') }
}

/** A message as ANAF lists it — every field a string. */
const toAnafMessage = (message: Message) => ({
  data_creare: anafStamp(message.createdAt),
  cif: message.cif,
  id_solicitare: message.uploadIndex,
  detalii: message.detalii,
  tip: message.tip,
  id: message.id,
})

export const efacturaRoutes = (context: AppContext) => {
  const { store } = context
  const app = new Hono<AppEnv>()
  // Per route, not app.use('*'): this app is mounted at '/', where a wildcard
  // middleware would also guard the public validare/transformare and the console.
  const auth = requireAccessToken(context)

  const handleUpload = (endpoint: Upload['endpoint']) =>
    app.post(`/:environment{prod|test}/FCTEL/rest/${endpoint}`, auth, async (c) => {
      const now = context.now()
      const principal = c.get('principal')
      if (!principal) throw new Error('requireAccessToken did not run')
      const { user, token } = principal
      const standard = c.req.query('standard')
      const cif = c.req.query('cif')
      if (!standard || !cif) return badRequest(c, texts.uploadParametersRequired, now)
      const body = new Uint8Array(await c.req.arrayBuffer())
      c.set('requestBody', body)
      if (body.length === 0) return badRequest(c, texts.uploadBodyRequired, now)

      if (!isStandard(standard)) return uploadRejected(c, now, texts.standardValues)
      if (!isNumericParameter(cif)) return uploadRejected(c, now, texts.cifNotNumber(cif))
      const flags = {
        extern: c.req.query('extern'),
        autofactura: c.req.query('autofactura'),
        executare: c.req.query('executare'),
      }
      if (flags.extern !== undefined && flags.extern !== 'DA') return uploadRejected(c, now, texts.externValue)
      if (flags.autofactura !== undefined && flags.autofactura !== 'DA') {
        return uploadRejected(c, now, texts.autofacturaValue)
      }
      if (flags.executare !== undefined && flags.executare !== 'DA') return uploadRejected(c, now, texts.executareValue)
      if (body.length > MAX_UPLOAD_BYTES) return uploadRejected(c, now, texts.tooLarge)
      if (user.cuis.length === 0) return uploadRejected(c, now, texts.noSpvRights)
      if (!user.cuis.includes(cif)) return uploadRejected(c, now, texts.noRightsForCif(cif))

      const xml = new TextDecoder().decode(body)
      const malformed = checkWellFormed(xml)
      if (malformed) {
        return uploadRejected(c, now, texts.saxError(malformed.line, malformed.column, malformed.message))
      }
      const root = rootElementName(xml) ?? ''
      if (root !== ROOT_FOR_STANDARD[standard]) {
        const position = rootTagPosition(xml)
        return uploadRejected(
          c,
          now,
          texts.saxError(
            position.line,
            position.column,
            `cvc-elt.1.a: Cannot find the declaration of element '${root}'.`,
          ),
        )
      }
      if (standard === 'RASP' && !withinDailyLimit(context, 'rasp', cif, limits.raspPerCifPerDay)) {
        return uploadRejected(c, now, texts.raspLimit(cif))
      }

      // Armed upload faults fire only on an upload that passed every synchronous check.
      const fault = store.faults.take(uploadFaults)
      if (fault === 'upload-http-500') return c.json({ message: 'Internal Server Error', status: '500' }, 500)
      if (fault === 'upload-rejected') return uploadRejected(c, now, texts.technicalError('SIM-1'))

      const uploadIndex = store.nextId('upload')
      store.uploads.insert({
        uploadIndex,
        environment: c.req.param('environment') === 'test' ? 'test' : 'prod',
        endpoint,
        standard,
        cif,
        extern: flags.extern === 'DA',
        autofactura: flags.autofactura === 'DA',
        executare: flags.executare === 'DA',
        xml: body,
        size: body.length,
        userId: user.id,
        clientId: token.clientId,
        uploadedAt: now,
        processAt: now + store.settings.get().processingDelaySeconds * 1000,
        status: 'in prelucrare',
        processedAt: null,
        validator: null,
        errors: [],
        forcedOutcome: fault,
        downloadId: null,
        document: null,
        sellerCui: null,
        buyerCui: null,
        invoiceNumber: null,
        issueDate: null,
        currency: null,
        payableAmount: null,
        typeCode: null,
      })
      c.set('uploadIndex', uploadIndex)
      // ANAF kept the upload, but the answer carrying its index never arrives.
      if (fault === 'upload-lost-response') return c.html(BAD_GATEWAY_PAGE, 502)
      return uploadAccepted(c, uploadIndex, now)
    })

  handleUpload('upload')
  handleUpload('uploadb2c')

  app.get('/:environment{prod|test}/FCTEL/rest/stareMesaj', auth, async (c) => {
    const now = context.now()
    const { user } = c.get('principal') ?? {}
    if (!user) throw new Error('requireAccessToken did not run')
    const idIncarcare = c.req.query('id_incarcare')
    if (idIncarcare === undefined) return badRequest(c, texts.statusParameterRequired, now)
    if (!isNumericParameter(idIncarcare)) return statusError(c, texts.statusIdNotInteger(idIncarcare))
    if (user.cuis.length === 0) return statusError(c, texts.noSpvRightsStatus)
    // Settle first, so a poll right after the delay sees the final state.
    await context.processor.settleDue()
    const upload = store.uploads.get(idIncarcare)
    if (!upload) return statusError(c, texts.statusNotFound(idIncarcare))
    c.set('uploadIndex', upload.uploadIndex)
    if (!user.cuis.includes(upload.cif)) return statusError(c, texts.statusNoRights(idIncarcare))
    if (!withinDailyLimit(context, 'stareMesaj', idIncarcare, limits.statusPerUploadPerDay)) {
      return statusError(c, texts.statusLimit(limits.statusPerUploadPerDay))
    }
    return statusAnswer(c, upload.status, upload.downloadId)
  })

  /** Shared by both list endpoints: rights + filter, then the mailbox's messages. */
  const readMailbox = (
    user: { cuis: string[] },
    cif: string,
    filter: string | undefined,
    from: number,
    to: number,
  ): { error: string } | { messages: Message[] } => {
    if (!isNumericParameter(cif)) return { error: texts.cifNotNumber(cif) }
    if (filter !== undefined && !Object.hasOwn(FILTER_TIPS, filter)) return { error: texts.filterValues }
    if (user.cuis.length === 0) return { error: texts.noSpvRights }
    if (!user.cuis.includes(cif)) return { error: texts.noRightsForCif(cif) }
    return {
      messages: store.messages.forCif(cif, from, to, filter === undefined ? null : (FILTER_TIPS[filter] ?? null)),
    }
  }

  app.get('/:environment{prod|test}/FCTEL/rest/listaMesajeFactura', auth, async (c) => {
    const now = context.now()
    const { user } = c.get('principal') ?? {}
    if (!user) throw new Error('requireAccessToken did not run')
    const days = c.req.query('zile')
    const cif = c.req.query('cif')
    if (days === undefined || cif === undefined) return badRequest(c, texts.listParametersRequired, now)
    if (!/^-?\d+$/.test(days)) return listError(c, texts.daysNotInteger(days))
    if (Number(days) < 1 || Number(days) > 60) return listError(c, texts.daysRange)
    await context.processor.settleDue()
    const result = readMailbox(user, cif, c.req.query('filtru'), now - Number(days) * DAY_MS, now)
    if ('error' in result) return listError(c, result.error)
    if (!withinDailyLimit(context, 'listaMesajeFactura', cif, limits.listPerCifPerDay)) {
      return listError(c, texts.listLimit(limits.listPerCifPerDay))
    }
    if (result.messages.length === 0) return listError(c, texts.listEmpty(days))
    if (result.messages.length > limits.messagesPerPage) return listError(c, texts.listTooLong)
    return c.json({
      mesaje: result.messages.map(toAnafMessage),
      serial: user.serial,
      cui: user.cuis.join(','),
      titlu: `Lista Mesaje disponibile din ultimele ${days} zile`,
    })
  })

  app.get('/:environment{prod|test}/FCTEL/rest/listaMesajePaginatieFactura', auth, async (c) => {
    const now = context.now()
    const { user } = c.get('principal') ?? {}
    if (!user) throw new Error('requireAccessToken did not run')
    const { startTime, endTime, cif, pagina } = c.req.query()
    if (startTime === undefined || endTime === undefined || cif === undefined || pagina === undefined) {
      return badRequest(c, texts.pagedParametersRequired, now)
    }
    if (!/^\d+$/.test(startTime)) return listError(c, texts.timeNotInteger('startTime', startTime))
    if (!/^\d+$/.test(endTime)) return listError(c, texts.timeNotInteger('endTime', endTime))
    if (!/^\d+$/.test(pagina)) return listError(c, texts.pageNotInteger(pagina))
    const start = Number(startTime)
    const end = Number(endTime)
    const page = Number(pagina)
    if (start < now - 60 * DAY_MS) return listError(c, texts.startTooOld(start, now))
    if (end > now) return listError(c, texts.endInFuture(end, now))
    if (end <= start) return listError(c, texts.endBeforeStart(end, start))
    await context.processor.settleDue()
    const result = readMailbox(user, cif, c.req.query('filtru'), start, end)
    if ('error' in result) return listError(c, result.error)
    if (!withinDailyLimit(context, 'listaMesajePaginatieFactura', cif, limits.pagedListPerCifPerDay)) {
      return listError(c, texts.listLimit(limits.pagedListPerCifPerDay))
    }
    if (result.messages.length === 0) return listError(c, texts.pagedEmpty)
    const pages = Math.ceil(result.messages.length / limits.messagesPerPage)
    if (page > pages) return listError(c, texts.pageTooHigh(page, pages))
    const pageNumber = Math.max(page, 1)
    const slice = result.messages.slice((pageNumber - 1) * limits.messagesPerPage, pageNumber * limits.messagesPerPage)
    return c.json({
      mesaje: slice.map(toAnafMessage),
      numar_inregistrari_in_pagina: slice.length,
      numar_total_inregistrari_per_pagina: limits.messagesPerPage,
      numar_total_inregistrari: result.messages.length,
      numar_total_pagini: pages,
      index_pagina_curenta: pageNumber,
      serial: user.serial,
      cui: user.cuis.join(','),
      titlu: `Lista Mesaje disponibile din intervalul ${anafDateTime(start)} - ${anafDateTime(end)}`,
    })
  })

  app.get('/:environment{prod|test}/FCTEL/rest/descarcare', auth, (c) => {
    const now = context.now()
    const { user } = c.get('principal') ?? {}
    if (!user) throw new Error('requireAccessToken did not run')
    const id = c.req.query('id')
    if (id === undefined) return badRequest(c, texts.downloadParameterRequired, now)
    if (!isNumericParameter(id)) return downloadError(c, texts.downloadIdNotInteger(id))
    const message = store.messages.get(id)
    if (!message) return downloadError(c, texts.downloadNotFound(id))
    c.set('uploadIndex', message.uploadIndex)
    if (!user.cuis.includes(message.cif)) return downloadError(c, texts.downloadNoRights)
    if (now - message.createdAt > RETENTION_MS) return downloadError(c, texts.downloadExpired)
    if (!withinDailyLimit(context, 'descarcare', id, limits.downloadsPerMessagePerDay)) {
      return downloadError(c, texts.downloadLimit(limits.downloadsPerMessagePerDay))
    }
    const archive = archiveForUpload(context, message.uploadIndex)
    if (!archive) return downloadError(c, texts.downloadNotFound(id))
    return c.body(archive as Uint8Array<ArrayBuffer>, 200, {
      'Content-Type': 'application/zip',
      'Content-Disposition': contentDisposition('attachment', `${id}.zip`),
    })
  })

  return app
}

/** The ZIP `descarcare` serves for an upload, or null while it has none. */
export const archiveForUpload = (context: AppContext, uploadIndex: string): Uint8Array | null => {
  const upload = context.store.uploads.get(uploadIndex)
  if (!upload || upload.processedAt === null || !upload.downloadId) return null
  const documentBytes =
    upload.status === 'ok'
      ? upload.xml
      : new TextEncoder().encode(buildErrorXml(upload.uploadIndex, upload.cif, upload.errors))
  return buildArchive({
    uploadIndex: upload.uploadIndex,
    documentBytes,
    modifiedAt: upload.processedAt,
    secret: context.store.settings.secret(),
  })
}
