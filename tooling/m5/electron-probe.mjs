import { mkdirSync, mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { createServer } from '../../apps/store-core/dist/server.js'
import { launch } from './electron-start.mjs'
const root = fileURLToPath(new URL('../../', import.meta.url))
const parent = join(root, '.local', 'test')
mkdirSync(parent, { recursive: true })
const dir = mkdtempSync(join(parent, 'electron-'))
const core = await createServer({
  store: true,
  webRoot: join(root, 'apps', 'pos', 'dist'),
  dbPath: join(dir, 'store.sqlite'),
})
try {
  const origin = await core.listen({ host: '127.0.0.1', port: 0 })
  for (const step of ['setup', 'reopen']) {
    await launch(origin, { dir, step })
    const response = await globalThis.fetch(origin + '/api/health')
    assert.equal((await response.json()).ok, true)
  }
  console.log('L05 · Store Core stayed healthy after both desktop exits')
} finally {
  await core.close()
}
