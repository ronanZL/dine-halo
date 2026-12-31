import { schedule } from './platform/backup.ts'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { config } from './config.ts'
import { createServer } from './server.ts'
const options = config()
mkdirSync(dirname(options.logPath), { recursive: true })
const app = await createServer(options)
if (options.store && !options.simulation) app.addHook('onClose', schedule(options.dbPath))
try {
  const url = await app.listen({ host: options.host, port: options.port })
  console.log('Store Core', url)
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => void app.close())
} catch (error) {
  await app.close()
  throw error
}
