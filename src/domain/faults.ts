/**
 * One-shot failures armed from the console. Each armed fault fires once, at
 * the first request that reaches its trigger point, then disappears.
 */
export const faultKinds = {
  'upload-rejected': 'Next upload is rejected synchronously (ExecutionStatus="1", technical error)',
  'upload-http-500': 'Next upload answers HTTP 500 (the upload is not recorded)',
  'upload-lost-response':
    'Next upload is recorded and processed normally, but its answer is lost: HTTP 502, no index_incarcare',
  nok: 'Next upload is processed as nok (ERORI FACTURA + error ZIP)',
  'xml-errors': 'Next upload ends as "XML cu erori nepreluat de sistem" (no download id)',
  stuck: 'Next upload stays "in prelucrare" until the fault list is cleared',
  'token-rejected': 'Next authenticated API call is refused as an invalid token',
  'rate-limited': 'Next authenticated API call answers HTTP 429',
} as const

export type FaultKind = keyof typeof faultKinds

export const isFaultKind = (value: string): value is FaultKind => Object.hasOwn(faultKinds, value)

/** Faults consumed by the upload handler vs. by the Bearer-token check. */
export const uploadFaults: readonly FaultKind[] = [
  'upload-rejected',
  'upload-http-500',
  'upload-lost-response',
  'nok',
  'xml-errors',
  'stuck',
]
export const requestFaults: readonly FaultKind[] = ['token-rejected', 'rate-limited']
