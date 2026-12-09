import type { UploadStatus } from '../store/store.ts'
import { html, type SafeHtml } from './html.ts'

export type Language = 'en' | 'ro'

/** Groups a decimal string's integer part without converting it to a float. */
export const formatAmount = (value: string | null | undefined, language: Language): string => {
  if (!value) return '—'
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(value.trim())
  if (!match) return value
  const [, sign, integerPart = '', fraction] = match
  const grouping = language === 'ro' ? '.' : ','
  const decimal = language === 'ro' ? ',' : '.'
  const grouped = integerPart.replace(/\B(?=(\d{3})+(?!\d))/g, grouping)
  return `${sign}${grouped}${fraction ? decimal + fraction : ''}`
}

export const money = (value: string | null | undefined, currency: string | null | undefined, language: Language) =>
  value ? `${formatAmount(value, language)} ${currency ?? ''}`.trim() : '—'

const statusLabels: Record<UploadStatus, Record<Language, string>> = {
  'in prelucrare': { en: 'in prelucrare', ro: 'În prelucrare' },
  ok: { en: 'ok', ro: 'Validată' },
  nok: { en: 'nok', ro: 'Respinsă' },
  'XML cu erori nepreluat de sistem': { en: 'XML cu erori', ro: 'XML cu erori — nepreluat' },
}

const statusTone: Record<UploadStatus, string> = {
  'in prelucrare': 'pending',
  ok: 'ok',
  nok: 'bad',
  'XML cu erori nepreluat de sistem': 'bad',
}

export const statusPill = (status: UploadStatus, language: Language): SafeHtml =>
  html`<span class="pill pill-${statusTone[status]}" title="${status}">${statusLabels[status][language]}</span>`

export const tipTone = (tip: string): string =>
  tip === 'ERORI FACTURA' ? 'bad' : tip === 'FACTURA PRIMITA' ? 'in' : tip === 'FACTURA TRIMISA' ? 'out' : 'neutral'

export const tipPill = (tip: string): SafeHtml => html`<span class="pill pill-${tipTone(tip)}">${tip}</span>`

/**
 * ANAF's validator reports schematron failures as
 * `tipAssert=…; codEroare=BR-CO-25; localizareEroare=…; textEroare=…; expresieValidata=…`.
 * Show the rule and its text first, the rest underneath.
 */
export const anafError = (message: string): SafeHtml => {
  const fields = new Map(
    [
      ...message.matchAll(
        /(tipAssert|codEroare|localizareEroare|textEroare|expresieValidata)=(.*?)(?=; (?:tipAssert|codEroare|localizareEroare|textEroare|expresieValidata)=|$)/gs,
      ),
    ].map((match) => [match[1] ?? '', (match[2] ?? '').trim()]),
  )
  const text = fields.get('textEroare')
  if (!text) return html`${message}`
  return html`<strong>${fields.get('codEroare') ?? ''}</strong> ${text.replace(/^\[[^\]]+\]-/, '')}
    <div class="muted small">${fields.get('localizareEroare') ?? ''}</div>`
}
