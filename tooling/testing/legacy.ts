import { DatabaseSync } from 'node:sqlite'
import { resolve, sep } from 'node:path'
import type { createServer } from '../../apps/store-core/src/server.ts'

// Recreate a pre-M8.1 merchant for regression suites that began before drawer enrollment.
export function previousMerchant(start: typeof createServer): typeof createServer {
  return async (config) => {
    const app = await start(config)
    if (config.store) {
      const file = resolve(config.dbPath)
      if (!file.includes(sep + '.local' + sep + 'test' + sep))
        throw Error('Expected temporary test database')
      const db = new DatabaseSync(file)
      try {
        db.exec('UPDATE m8_policy SET legacy=1 WHERE id=1 AND legacy=0')
      } finally {
        db.close()
      }
    }
    return app
  }
}
