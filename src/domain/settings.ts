import { z } from 'zod'

/** Runtime knobs, editable in the console and seedable from the config file. */
export const settingsSchema = z.object({
  /** Seconds an upload stays `in prelucrare` before it is validated (real ANAF: ~1 minute). */
  processingDelaySeconds: z.number().int().min(0).max(3600),
  /**
   * `anaf`: send the XML to ANAF's real public validator (falls back to local checks when unreachable).
   * `local`: the simulator's own structural checks. `none`: accept anything well-formed.
   */
  validation: z.enum(['anaf', 'local', 'none']),
  /** Reject a second upload of the same seller + number + issue date, as ANAF does. */
  rejectDuplicates: z.boolean(),
  /** Enforce ANAF's daily per-message / per-CUI quotas and the 1000 calls/minute cap. */
  enforceLimits: z.boolean(),
  /** Real ANAF: 90 days. */
  accessTokenLifetimeSeconds: z.number().int().min(60),
  /** Real ANAF: 365 days. */
  refreshTokenLifetimeSeconds: z.number().int().min(60),
  /** HTTP status for a missing / invalid / expired Bearer token. Observed: 401; ANAF's OAuth PDF says 403. */
  tokenErrorStatus: z.union([z.literal(401), z.literal(403)]),
})

export type Settings = z.infer<typeof settingsSchema>

export const defaultSettings: Settings = {
  processingDelaySeconds: 10,
  validation: 'anaf',
  rejectDuplicates: true,
  enforceLimits: true,
  accessTokenLifetimeSeconds: 90 * 24 * 60 * 60,
  refreshTokenLifetimeSeconds: 365 * 24 * 60 * 60,
  tokenErrorStatus: 401,
}

export const settingsPatchSchema = settingsSchema.partial()
export type SettingsPatch = z.infer<typeof settingsPatchSchema>
