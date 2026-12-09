/**
 * Romanian fiscal codes (CUI / CIF). The API takes them bare and numeric; the
 * invoice XML may carry them with an `RO` VAT prefix.
 */

const CHECKSUM_KEY = '753217532'

/** Strip spaces and an optional `RO` prefix; null unless what remains is 2–10 digits. */
export const normalizeCui = (raw: string | undefined | null): string | null => {
  if (!raw) return null
  const compact = raw.replace(/\s+/g, '').toUpperCase()
  const digits = compact.startsWith('RO') ? compact.slice(2) : compact
  return /^\d{2,10}$/.test(digits) ? digits : null
}

/** The CUI control digit: body digits × `753217532` right-aligned, sum × 10 mod 11, 10 → 0. */
export const hasValidCuiChecksum = (cui: string): boolean => {
  if (!/^\d{2,10}$/.test(cui)) return false
  const body = cui.slice(0, -1).padStart(9, '0')
  let sum = 0
  for (let position = 0; position < 9; position += 1) {
    sum += Number(body[position]) * Number(CHECKSUM_KEY[position])
  }
  const control = ((sum * 10) % 11) % 10
  return control === Number(cui.at(-1))
}

/** ANAF's "is a number" test for the `cif` query parameter. */
export const isNumericParameter = (value: string): boolean => /^\d+$/.test(value)
