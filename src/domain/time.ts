/**
 * ANAF stamps everything in Romanian local time (Europe/Bucharest), in a
 * handful of fixed formats. All formatting goes through here.
 */

const TIME_ZONE = 'Europe/Bucharest'

const partsFormatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
})

interface BucharestParts {
  year: string
  month: string
  day: string
  hour: string
  minute: string
  second: string
}

const bucharestParts = (moment: Date | number): BucharestParts => {
  const parts = Object.fromEntries(
    partsFormatter
      .formatToParts(typeof moment === 'number' ? new Date(moment) : moment)
      .map((part) => [part.type, part.value]),
  )
  return {
    year: parts.year ?? '',
    month: parts.month ?? '',
    day: parts.day ?? '',
    hour: parts.hour ?? '',
    minute: parts.minute ?? '',
    second: parts.second ?? '',
  }
}

/** `yyyyMMddHHmm` — `dateResponse` on upload and `data_creare` on messages. */
export const anafStamp = (moment: Date | number): string => {
  const parts = bucharestParts(moment)
  return `${parts.year}${parts.month}${parts.day}${parts.hour}${parts.minute}`
}

/** `dd-MM-yyyy HH:mm:ss` — list titles, time-window errors, HTTP 400 timestamps. */
export const anafDateTime = (moment: Date | number): string => {
  const parts = bucharestParts(moment)
  return `${parts.day}-${parts.month}-${parts.year} ${parts.hour}:${parts.minute}:${parts.second}`
}

/** `yyyy-MM-dd` in Bucharest — duplicate-invoice errors and daily quota buckets. */
export const bucharestDate = (moment: Date | number): string => {
  const parts = bucharestParts(moment)
  return `${parts.year}-${parts.month}-${parts.day}`
}

/** `yyyy-MM-dd HH:mm:ss` in Bucharest — what the console and the SPV view show. */
export const displayDateTime = (moment: Date | number): string => {
  const parts = bucharestParts(moment)
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second}`
}

export const DAY_MS = 24 * 60 * 60 * 1000
