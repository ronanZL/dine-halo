import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
export function config() {
  const root = fileURLToPath(new URL('../../../', import.meta.url))
  const env = join(root, '.env')
  if (existsSync(env)) process.loadEnvFile(env)
  const port = Number(process.env.STORE_PORT ?? 4310)
  const mode = process.env.DINEHALO_ENV ?? 'dev'
  if (!Number.isInteger(port) || port < 1 || port > 65535 || !['demo', 'dev'].includes(mode))
    throw Error('Invalid Store Core configuration')
  const approvalMode = process.env.DINEHALO_APPROVAL_MODE ?? 'relaxed'
  if (approvalMode !== 'relaxed' && approvalMode !== 'tiered' && approvalMode !== 'strict')
    throw Error('Invalid DINEHALO_APPROVAL_MODE')
  const dir = join(root, '.local', mode)
  const pointer = join(dir, 'active')
  const name = mode === 'demo' && existsSync(pointer) ? readFileSync(pointer, 'utf8').trim() : 'store'
  if (!/^[a-z0-9-]+$/.test(name)) throw Error('Invalid demo database name')
  return {
    approvalMode,
    port,
    dbPath: join(dir, name + '.sqlite'),
    logPath: join(dir, 'logs', 'store.log'),
  } as const
}
