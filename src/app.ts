/**
 * Assembles the HTTP app. Kept separate from `main.ts` so tests drive it
 * in-process with `app.request()`.
 */
import { type Context, Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { except } from 'hono/combine'

import type { AppContext, AppEnv } from './http/context.ts'
import { adminApiRoutes } from './http/admin-api.ts'
import { efacturaRoutes } from './http/anaf/efactura.ts'
import { apiLogMiddleware } from './http/anaf/middleware.ts'
import { oauthRoutes } from './http/anaf/oauth.ts'
import { publicServiceRoutes } from './http/anaf/public-services.ts'
import { loginRoutes, requireConsole, sameOriginOnly } from './http/console/auth.ts'
import { consoleRoutes } from './http/console/routes.ts'
import { spvRoutes } from './http/spv/routes.ts'

/** Path prefixes of the ANAF surface: logged, and never behind the console password. */
const ANAF_PREFIXES = ['/anaf-oauth2/', '/prod/', '/test/', '/api/PlatitorTvaRest/', '/PlatitorTvaRest/']
const PUBLIC_PREFIXES = [...ANAF_PREFIXES, '/spv/', '/login', '/logout', '/health']

/** Bodies above this are refused before anything reads them: ANAF's 10 MB upload limit plus headroom for its own error. */
const ANAF_BODY_LIMIT = 12 * 1024 * 1024
const CONSOLE_BODY_LIMIT = 1024 * 1024

export const createApp = (context: AppContext): Hono<AppEnv> => {
  const app = new Hono<AppEnv>()
  const logCall = apiLogMiddleware(context)
  const guardConsole = requireConsole(context)
  const tooLarge = bodyLimit({
    maxSize: ANAF_BODY_LIMIT,
    onError: (c) => c.json({ message: 'Payload Too Large', status: '413' }, 413),
  })
  const consoleTooLarge = bodyLimit({ maxSize: CONSOLE_BODY_LIMIT, onError: (c) => c.text('Payload Too Large', 413) })

  const isAnafPath = (c: Context) => ANAF_PREFIXES.some((prefix) => c.req.path.startsWith(prefix))
  const isPublicPath = (c: Context) =>
    PUBLIC_PREFIXES.some((prefix) => c.req.path === prefix || c.req.path.startsWith(prefix))

  // ANAF surface: size cap, then the API log. The certificate picker is also a browser form.
  for (const prefix of ANAF_PREFIXES) app.use(`${prefix}*`, tooLarge, logCall)
  app.use('/anaf-oauth2/v1/authorize', sameOriginOnly)
  // Everything else: size cap, no cross-site writes, and the console password except on public pages.
  app.use('*', except(isAnafPath, consoleTooLarge, sameOriginOnly, except(isPublicPath, guardConsole)))

  app.get('/health', (c) => c.json({ status: 'ok' }))
  app.route('/', oauthRoutes(context))
  app.route('/', efacturaRoutes(context))
  app.route('/', publicServiceRoutes(context))
  app.route('/', spvRoutes(context))
  app.route('/', loginRoutes(context))
  app.route('/', adminApiRoutes(context))
  app.route('/', consoleRoutes(context))

  app.onError((error, c) => {
    context.log(`unhandled error on ${c.req.method} ${c.req.path}: ${error.stack ?? String(error)}`)
    return c.json({ message: 'Internal Server Error', status: '500' }, 500)
  })
  return app
}
