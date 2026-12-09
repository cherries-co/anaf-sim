/**
 * Entry point: `node src/main.ts` (Node 26 runs the TypeScript directly).
 */
import { serve } from '@hono/node-server'

import { createApp } from './app.ts'
import { loadRuntimeConfig } from './config.ts'
import { createAnafRelay } from './domain/anaf-relay.ts'
import { createProcessor } from './domain/processing.ts'
import { applyFileConfig } from './domain/provisioning.ts'
import { bucharestDate } from './domain/time.ts'
import { createStore } from './store/store.ts'

const log = (message: string) => console.log(`[anaf-sim] ${message}`)

const config = loadRuntimeConfig()
const store = createStore(config.databasePath)
const now = () => Date.now()
applyFileConfig(store, config.file, now())
store.counters.pruneExcept(bucharestDate(now()))

const relay = createAnafRelay({ baseUrl: config.anafPublicServicesUrl, perMinute: config.anafRelayPerMinute, now })
const processor = createProcessor({ store, now, relay, log })
processor.start()

const app = createApp({ store, processor, relay, config, now, log })
const server = serve({ fetch: app.fetch, hostname: config.host, port: config.port }, (info) => {
  log(`listening on http://${config.host === '0.0.0.0' ? 'localhost' : config.host}:${info.port}`)
  log(`database ${config.databasePath}`)
  log(`config ${config.fileSource ?? '(none — empty simulator)'}`)
  log(
    `${store.companies.list().length} companies, ${store.users.list().length} SPV users, ${store.apps.list().length} apps; console ${
      config.adminPassword ? 'password-protected' : 'open (set ANAF_SIM_ADMIN_PASSWORD to protect it)'
    }`,
  )
})

server.on('error', (error: NodeJS.ErrnoException) => {
  if (error.code === 'EADDRINUSE') {
    log(`port ${config.port} is already in use — stop whatever holds it, or start with ANAF_SIM_PORT=<another port>`)
    process.exit(1)
  }
  throw error
})

const shutdown = () => {
  processor.stop()
  server.close(() => {
    store.close()
    process.exit(0)
  })
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
