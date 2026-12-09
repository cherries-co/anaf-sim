/**
 * Process configuration: environment variables plus an optional JSON file
 * that declares the companies, SPV users and OAuth apps to provision. Nothing
 * is built in — an empty config gives an empty simulator.
 */
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { z } from 'zod'

import { normalizeCui } from './domain/cui.ts'
import { settingsPatchSchema } from './domain/settings.ts'

const cuiSchema = z.string().transform((value, context) => {
  const cui = normalizeCui(value)
  if (!cui) {
    context.addIssue({ code: 'custom', message: `"${value}" is not a CUI (2–10 digits, optional RO prefix)` })
    return z.NEVER
  }
  return cui
})

export const companyConfigSchema = z.object({
  cui: cuiSchema,
  name: z.string().min(1),
  vatPayer: z.boolean().default(true),
  registrationNumber: z.string().optional(),
  address: z.string().optional(),
  city: z.string().optional(),
  county: z.string().optional(),
  postalCode: z.string().optional(),
  country: z.string().length(2).default('RO'),
  iban: z.string().optional(),
})

export const userConfigSchema = z.object({
  id: z.string().regex(/^[A-Za-z0-9_.-]+$/, 'letters, digits, "_", "." and "-" only'),
  name: z.string().min(1),
  /** CUIs this person has SPV rights for. */
  cuis: z.array(cuiSchema).default([]),
})

export const appConfigSchema = z.object({
  name: z.string().min(1),
  clientId: z.string().min(1),
  clientSecret: z.string().min(1),
  redirectUris: z.array(z.url()).min(1),
})

export const fileConfigSchema = z.object({
  companies: z.array(companyConfigSchema).default([]),
  users: z.array(userConfigSchema).default([]),
  apps: z.array(appConfigSchema).default([]),
  settings: settingsPatchSchema.optional(),
})

export type FileConfig = z.infer<typeof fileConfigSchema>
export type CompanyConfig = z.infer<typeof companyConfigSchema>

export interface RuntimeConfig {
  host: string
  port: number
  databasePath: string
  /** When set, the console (not the ANAF API, not the SPV links) asks for this password. */
  adminPassword: string | null
  /** Origin used in share links and the console's connection hints; defaults to the request's origin. */
  publicUrl: string | null
  /** Base URL of ANAF's real public services (validare, transformare). */
  anafPublicServicesUrl: string
  /** Calls per minute the simulator may make to those services, all callers together. */
  anafRelayPerMinute: number
  file: FileConfig
  /** Where `file` came from, for the console. */
  fileSource: string | null
}

const readFileConfig = (environment: NodeJS.ProcessEnv): { config: FileConfig; source: string | null } => {
  const inline = environment.ANAF_SIM_CONFIG_JSON
  if (inline) {
    return { config: parseFileConfig(inline, 'ANAF_SIM_CONFIG_JSON'), source: 'ANAF_SIM_CONFIG_JSON' }
  }
  const explicitPath = environment.ANAF_SIM_CONFIG
  if (explicitPath) {
    const path = resolve(explicitPath)
    if (!existsSync(path)) throw new Error(`ANAF_SIM_CONFIG points at ${path}, which does not exist`)
    return { config: parseFileConfig(readFileSync(path, 'utf8'), path), source: path }
  }
  // Defaults: ./anaf-sim.json (local runs), then /config/anaf-sim.json (the Docker image's mount point).
  const path = [resolve('anaf-sim.json'), '/config/anaf-sim.json'].find((candidate) => existsSync(candidate))
  if (!path) return { config: fileConfigSchema.parse({}), source: null }
  return { config: parseFileConfig(readFileSync(path, 'utf8'), path), source: path }
}

export const parseFileConfig = (json: string, origin: string): FileConfig => {
  let data: unknown
  try {
    data = JSON.parse(json)
  } catch (error) {
    throw new Error(`${origin} is not valid JSON: ${String(error)}`)
  }
  const parsed = fileConfigSchema.safeParse(data)
  if (!parsed.success) {
    throw new Error(`${origin} is not a valid anaf-sim config:\n${z.prettifyError(parsed.error)}`)
  }
  return parsed.data
}

export const loadRuntimeConfig = (environment: NodeJS.ProcessEnv = process.env): RuntimeConfig => {
  const { config, source } = readFileConfig(environment)
  const port = Number(environment.ANAF_SIM_PORT ?? 3003)
  if (!Number.isInteger(port) || port <= 0) throw new Error(`ANAF_SIM_PORT must be a port number`)
  return {
    host: environment.ANAF_SIM_HOST ?? '0.0.0.0',
    port,
    databasePath: resolve(environment.ANAF_SIM_DATABASE ?? 'data/anaf-sim.db'),
    adminPassword: environment.ANAF_SIM_ADMIN_PASSWORD || null,
    publicUrl: environment.ANAF_SIM_PUBLIC_URL?.replace(/\/+$/, '') || null,
    anafPublicServicesUrl: (environment.ANAF_SIM_ANAF_PUBLIC_URL ?? 'https://webservicesp.anaf.ro').replace(/\/+$/, ''),
    anafRelayPerMinute: Number(environment.ANAF_SIM_ANAF_RELAY_PER_MINUTE ?? 30),
    file: config,
    fileSource: source,
  }
}
