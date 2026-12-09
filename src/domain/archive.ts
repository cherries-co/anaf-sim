/**
 * The `descarcare` ZIP, shaped like ANAF's: two deflated entries, signature
 * first — `semnatura_<index>.xml`, then `<index>.xml`. For an accepted invoice
 * `<index>.xml` is the uploaded file byte for byte; for a rejected one it is
 * the `mesajEroriFactuta` error document.
 */
import { createHash, createHmac } from 'node:crypto'

import { zipSync } from 'fflate'

import { escapeXml } from './xml-escape.ts'

const encoder = new TextEncoder()

/** The nok document — namespace typo ("Factuta") and capitalised attributes are ANAF's. */
export const buildErrorXml = (uploadIndex: string, cifEmitent: string, errors: readonly string[]): string =>
  [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    `<header xmlns="mfp:anaf:dgti:efactura:mesajEroriFactuta:v1" Index_incarcare="${escapeXml(uploadIndex)}" Cif_emitent="${escapeXml(cifEmitent)}">`,
    ...errors.map((error) => `    <Error errorMessage="${escapeXml(error)}"/>`),
    '</header>',
    '',
  ].join('\n')

/** Base64 wrapped every 76 characters with `&#13;` + newline, as ANAF's signer emits it. */
const wrapBase64 = (bytes: Uint8Array): string =>
  (
    Buffer.from(bytes)
      .toString('base64')
      .match(/.{1,76}/g) ?? []
  ).join('&#13;\n')

/**
 * An XMLDSig-shaped signature over the document. The digest is the real
 * SHA-256 of the signed bytes; the signature value is an HMAC (no real key),
 * and the subject names the simulator instead of the Ministry of Finance.
 */
export const buildSignatureXml = (signedBytes: Uint8Array, secret: string): string => {
  const digest = createHash('sha256').update(signedBytes).digest('base64')
  const signatureBytes = Buffer.concat(
    [0, 1, 2, 3, 4, 5, 6, 7].map((round) => createHmac('sha256', secret).update(`${round}:${digest}`).digest()),
  )
  const certificateBytes = createHash('sha512').update(`anaf-sim certificate:${secret}`).digest()
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="no"?>' +
    '<Signature xmlns="http://www.w3.org/2000/09/xmldsig#"><SignedInfo>' +
    '<CanonicalizationMethod Algorithm="http://www.w3.org/TR/2001/REC-xml-c14n-20010315"/>' +
    '<SignatureMethod Algorithm="http://www.w3.org/2000/09/xmldsig#rsa-sha1"/>' +
    '<Reference URI=""><DigestMethod Algorithm="http://www.w3.org/2001/04/xmlenc#sha256"/>' +
    `<DigestValue>${digest}</DigestValue></Reference></SignedInfo>` +
    `<SignatureValue>${wrapBase64(signatureBytes)}</SignatureValue>` +
    '<KeyInfo><X509Data><X509SubjectName>CN=ANAF SIMULATOR,O=anaf-sim,C=RO</X509SubjectName>' +
    `<X509Certificate>${wrapBase64(certificateBytes)}</X509Certificate></X509Data></KeyInfo></Signature>`
  )
}

export interface ArchiveInput {
  uploadIndex: string
  /** What goes into `<index>.xml`: the uploaded bytes (ok) or the error XML (nok). */
  documentBytes: Uint8Array
  /** Entry timestamps — the processing moment, so every download is byte-identical. */
  modifiedAt: number
  secret: string
}

export const buildArchive = ({ uploadIndex, documentBytes, modifiedAt, secret }: ArchiveInput): Uint8Array => {
  const mtime = new Date(modifiedAt)
  return zipSync(
    {
      [`semnatura_${uploadIndex}.xml`]: [encoder.encode(buildSignatureXml(documentBytes, secret)), { mtime }],
      [`${uploadIndex}.xml`]: [documentBytes, { mtime }],
    },
    { level: 6 },
  )
}
