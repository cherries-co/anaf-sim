/**
 * ANAF's response envelopes. Texts are verbatim from ANAF's own swagger files
 * and live captures — typos included ("inteorgare", "petru", "acesta",
 * "toatal") — because client code may match on them.
 */
import type { Context } from 'hono'

import { anafDateTime, anafStamp } from '../../domain/time.ts'
import { escapeXml } from '../../domain/xml-escape.ts'

const XML_DECLARATION = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'

const xmlResponse = (c: Context, body: string, status: 200 | 500 = 200) =>
  c.body(body, status, { 'Content-Type': 'application/xml;charset=UTF-8' })

export const uploadAccepted = (c: Context, uploadIndex: string, at: number) =>
  xmlResponse(
    c,
    `${XML_DECLARATION}\n<header xmlns="mfp:anaf:dgti:spv:respUploadFisier:v1" dateResponse="${anafStamp(at)}" ExecutionStatus="0" index_incarcare="${uploadIndex}"/>\n`,
  )

export const uploadRejected = (c: Context, at: number, ...messages: string[]) =>
  xmlResponse(
    c,
    [
      XML_DECLARATION,
      `<header xmlns="mfp:anaf:dgti:spv:respUploadFisier:v1" dateResponse="${anafStamp(at)}" ExecutionStatus="1">`,
      ...messages.map((message) => `    <Errors errorMessage="${escapeXml(message)}"/>`),
      '</header>',
      '',
    ].join('\n'),
  )

export const statusAnswer = (c: Context, stare: string, idDescarcare: string | null) =>
  xmlResponse(
    c,
    `${XML_DECLARATION}\n<header xmlns="mfp:anaf:dgti:efactura:stareMesajFactura:v1" stare="${escapeXml(stare)}"${
      idDescarcare ? ` id_descarcare="${idDescarcare}"` : ''
    }/>\n`,
  )

export const statusError = (c: Context, message: string) =>
  xmlResponse(
    c,
    [
      XML_DECLARATION,
      '<header xmlns="mfp:anaf:dgti:efactura:stareMesajFactura:v1">',
      `    <Errors errorMessage="${escapeXml(message)}"/>`,
      '</header>',
      '',
    ].join('\n'),
  )

/** Message-list problems (and the empty list) are HTTP 200 JSON. */
export const listError = (c: Context, eroare: string) => c.json({ eroare, titlu: 'Lista Mesaje' })

export const downloadError = (c: Context, eroare: string) => c.json({ eroare, titlu: 'Descarcare mesaj' })

/** Missing mandatory parameters: Spring-style HTTP 400. */
export const badRequest = (c: Context, message: string, at: number) =>
  c.json({ timestamp: anafDateTime(at), status: 400, error: 'Bad Request', message }, 400)

export const texts = {
  noSpvRights: 'Nu exista niciun CIF pentru care sa aveti drept in SPV',
  noSpvRightsStatus: 'Nu exista niciun CIF petru care sa aveti drept',
  noRightsForCif: (cif: string) => `Nu aveti drept in SPV pentru CIF=${cif}`,
  cifNotNumber: (cif: string) => `CIF introdus= ${cif} nu este un numar`,
  standardValues: 'Valorile acceptate pentru parametrul standard sunt UBL, CN, CII sau RASP',
  tooLarge: 'Marime fisier transmis mai mare de 10 MB.',
  externValue: 'Daca parametrul extern trebuie completat, valoarea acceptata este DA',
  autofacturaValue: 'Daca parametrul autofacturare trebuie completat, valoarea acceptata este DA',
  executareValue: 'Daca parametrul executare trebuie completat, valoarea acceptata este DA',
  technicalError: (code: string) => `A aparut o eroare tehnica. Cod: ${code}`,
  raspLimit: (cif: string) => `S-au incarcat deja 1000 de mesaje de tip RASP pentru cui=${cif} in cursul zilei`,
  saxError: (line: number, column: number, detail: string) =>
    `Fisierul transmis nu este valid. org.xml.sax.SAXParseException; lineNumber: ${line}; columnNumber: ${column}; ${detail} `,
  uploadParametersRequired: 'Parametrii standard si cif sunt obligatorii',
  uploadBodyRequired: 'Trebuie sa aveti atasat in request un fisier de tip xml',
  statusParameterRequired: 'Parametrul id_incarcare este obligatoriu',
  statusIdNotInteger: (value: string) => `Id_incarcare introdus= ${value} nu este un numar intreg`,
  statusNotFound: (value: string) => `Nu exista factura cu id_incarcare= ${value}`,
  statusNoRights: (value: string) => `Nu aveti dreptul de inteorgare pentru id_incarcare= ${value}`,
  statusLimit: (limit: number) => `S-au facut deja ${limit} descarcari de mesaj in cursul zilei`,
  listParametersRequired: 'Parametrii zile si cif sunt obligatorii',
  pagedParametersRequired: 'Parametrii startTime, endTime, cif si pagina sunt obligatorii',
  daysNotInteger: (value: string) => `Numarul de zile introdus= ${value} nu este un numar intreg`,
  daysRange: 'Numarul de zile trebuie sa fie intre 1 si 60',
  filterValues: 'Valorile acceptate pentru parametrul filtru sunt E, T, P sau R',
  listEmpty: (days: string) => `Nu exista mesaje in ultimele ${days} zile`,
  pagedEmpty: 'Nu exista mesaje in intervalul selectat',
  listTooLong:
    'Lista de mesaje este mai mare decat numarul de 500 elemente permise in pagina. Folositi endpoint-ul cu paginatie.',
  listLimit: (limit: number) =>
    `S-au facut deja ${limit} interogari de lista mesaje de catre utilizator in cursul zilei`,
  pageTooHigh: (page: number, pages: number) =>
    `Pagina solicitata ${page} este mai mare decat numarul toatal de pagini ${pages}`,
  startTooOld: (start: number, at: number) =>
    `startTime = ${anafDateTime(start)} nu poate fi mai vechi de 60 de zile fata de momentul requestului = ${anafDateTime(at)}`,
  endInFuture: (end: number, at: number) =>
    `endTime = ${anafDateTime(end)} nu poate in viitor fata de momentul requestului = ${anafDateTime(at)}`,
  endBeforeStart: (end: number, start: number) =>
    `endTime = ${anafDateTime(end)} nu poate fi <= startTime = ${anafDateTime(start)}`,
  timeNotInteger: (name: string, value: string) => `${name} introdus= ${value} nu este un numar intreg`,
  pageNotInteger: (value: string) => `Pagina introdusa= ${value} nu este un numar intreg`,
  downloadParameterRequired: 'Parametrul id este obligatoriu',
  downloadIdNotInteger: (value: string) => `Id descarcare introdus= ${value} nu este un numar intreg`,
  downloadNoRights: 'Nu aveti dreptul sa descarcati acesta factura',
  downloadNotFound: (value: string) => `Pentru id=${value} nu exista inregistrata nici o factura`,
  downloadLimit: (limit: number) => `S-au facut deja ${limit} descarcari de mesaj in cursul zilei`,
  downloadExpired:
    'Fisierul nu mai poate fi descarcat pentru ca a trecut perioada de 60 de zile in care este disponibil',
}

/** ANAF's daily quotas (limiteApeluriAPI). */
export const limits = {
  callsPerMinute: 1000,
  statusPerUploadPerDay: 100,
  listPerCifPerDay: 1500,
  pagedListPerCifPerDay: 100_000,
  downloadsPerMessagePerDay: 10,
  raspPerCifPerDay: 1000,
  messagesPerPage: 500,
} as const
