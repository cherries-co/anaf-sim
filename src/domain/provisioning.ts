/**
 * Applies the config file to the store at boot: companies, SPV users and
 * OAuth apps it declares are created or updated (and marked `config`, so the
 * console treats them as read-only). Entities the config no longer lists stay,
 * as ordinary editable ones.
 */
import type { FileConfig } from '../config.ts'
import type { Store } from '../store/store.ts'

export const applyFileConfig = (store: Store, config: FileConfig, now: number): void => {
  store.database.transaction(() => {
    const declaredCompanies = new Set(config.companies.map((company) => company.cui))
    for (const company of store.companies.list()) {
      if (company.source === 'config' && !declaredCompanies.has(company.cui)) {
        store.companies.upsert({ ...company, source: 'console' }, now)
      }
    }
    for (const company of config.companies) {
      store.companies.upsert(
        {
          cui: company.cui,
          name: company.name,
          vatPayer: company.vatPayer,
          registrationNumber: company.registrationNumber ?? null,
          address: company.address ?? null,
          city: company.city ?? null,
          county: company.county ?? null,
          postalCode: company.postalCode ?? null,
          country: company.country,
          iban: company.iban ?? null,
          source: 'config',
        },
        now,
      )
    }

    const declaredUsers = new Set(config.users.map((user) => user.id))
    for (const user of store.users.list()) {
      if (user.source === 'config' && !declaredUsers.has(user.id))
        store.users.upsert({ ...user, source: 'console' }, now)
    }
    for (const user of config.users) store.users.upsert({ ...user, source: 'config' }, now)

    const declaredApps = new Set(config.apps.map((app) => app.clientId))
    for (const app of store.apps.list()) {
      if (app.source === 'config' && !declaredApps.has(app.clientId))
        store.apps.upsert({ ...app, source: 'console' }, now)
    }
    for (const app of config.apps) store.apps.upsert({ ...app, source: 'config' }, now)

    if (config.settings) store.settings.update(config.settings)
  })
}
