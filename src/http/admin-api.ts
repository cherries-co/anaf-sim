/**
 * JSON admin API for scripts and test suites (same access rule as the
 * console): provision companies / users / apps, change settings, arm faults,
 * force processing, inspect an upload, reset.
 */
import { randomBytes } from 'node:crypto'

import { Hono } from 'hono'
import { z } from 'zod'

import { appConfigSchema, companyConfigSchema, userConfigSchema } from '../config.ts'
import { isFaultKind } from '../domain/faults.ts'
import { applyFileConfig } from '../domain/provisioning.ts'
import { settingsPatchSchema } from '../domain/settings.ts'
import type { AppContext, AppEnv } from './context.ts'

const appInputSchema = appConfigSchema.extend({
  clientId: z.string().min(1).optional(),
  clientSecret: z.string().min(1).optional(),
})

export const adminApiRoutes = (context: AppContext) => {
  const { store } = context
  const app = new Hono<AppEnv>()

  const body = async (c: { req: { json: () => Promise<unknown> } }): Promise<unknown> => c.req.json().catch(() => null)

  app.get('/api/admin/state', (c) =>
    c.json({
      settings: store.settings.get(),
      faults: store.faults.list(),
      companies: store.companies.list(),
      users: store.users.list(),
      apps: store.apps.list(),
    }),
  )

  app.patch('/api/admin/settings', async (c) => {
    const parsed = settingsPatchSchema.safeParse(await body(c))
    if (!parsed.success) return c.json({ error: z.prettifyError(parsed.error) }, 400)
    return c.json(store.settings.update(parsed.data))
  })

  app.post('/api/admin/companies', async (c) => {
    const parsed = companyConfigSchema.safeParse(await body(c))
    if (!parsed.success) return c.json({ error: z.prettifyError(parsed.error) }, 400)
    const company = parsed.data
    return c.json(
      store.companies.upsert(
        {
          ...company,
          registrationNumber: company.registrationNumber ?? null,
          address: company.address ?? null,
          city: company.city ?? null,
          county: company.county ?? null,
          postalCode: company.postalCode ?? null,
          iban: company.iban ?? null,
          source: 'console',
        },
        context.now(),
      ),
    )
  })

  app.post('/api/admin/users', async (c) => {
    const parsed = userConfigSchema.safeParse(await body(c))
    if (!parsed.success) return c.json({ error: z.prettifyError(parsed.error) }, 400)
    return c.json(store.users.upsert({ ...parsed.data, source: 'console' }, context.now()))
  })

  app.post('/api/admin/apps', async (c) => {
    const parsed = appInputSchema.safeParse(await body(c))
    if (!parsed.success) return c.json({ error: z.prettifyError(parsed.error) }, 400)
    return c.json(
      store.apps.upsert(
        {
          name: parsed.data.name,
          clientId: parsed.data.clientId ?? `sim_${randomBytes(12).toString('hex')}`,
          clientSecret: parsed.data.clientSecret ?? randomBytes(24).toString('base64url'),
          redirectUris: parsed.data.redirectUris,
          source: 'console',
        },
        context.now(),
      ),
    )
  })

  // Deletes only what the config does not declare (config entries are re-created at every start anyway).
  app.delete('/api/admin/users/:id', (c) => {
    const user = store.users.get(c.req.param('id'))
    if (user && user.source !== 'config') store.users.delete(user.id)
    return c.json({ ok: true })
  })

  app.delete('/api/admin/apps/:clientId', (c) => {
    const registered = store.apps.get(c.req.param('clientId'))
    if (registered && registered.source !== 'config') store.apps.delete(registered.clientId)
    return c.json({ ok: true })
  })

  app.delete('/api/admin/companies/:cui', (c) => {
    const company = store.companies.get(c.req.param('cui'))
    if (company && company.source !== 'config') store.companies.delete(company.cui)
    return c.json({ ok: true })
  })

  app.post('/api/admin/faults', async (c) => {
    const kind = ((await body(c)) as { kind?: unknown } | null)?.kind
    if (typeof kind !== 'string' || !isFaultKind(kind)) return c.json({ error: 'unknown fault kind' }, 400)
    store.faults.arm(kind, context.now())
    return c.json(store.faults.list())
  })

  app.delete('/api/admin/faults', (c) => {
    store.faults.clear()
    store.uploads.releaseStuck(context.now())
    return c.json([])
  })

  /** Finishes every pending upload now, ignoring the processing delay. */
  app.post('/api/admin/process', async (c) => {
    store.uploads.expedite(context.now())
    await context.processor.settleDue()
    return c.json({ ok: true })
  })

  app.get('/api/admin/uploads/:index', (c) => {
    const upload = store.uploads.get(c.req.param('index'))
    if (!upload) return c.json({ error: 'not found' }, 404)
    const { xml, document, ...summary } = upload
    return c.json({
      ...summary,
      xml: new TextDecoder().decode(xml),
      document: document ? (JSON.parse(document) as unknown) : null,
      messages: store.messages.forUpload(upload.uploadIndex),
    })
  })

  app.post('/api/admin/reset', (c) => {
    store.reset()
    applyFileConfig(store, context.config.file, context.now())
    return c.json({ ok: true })
  })

  return app
}
