import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { isIPv4 } from 'node:net'
import { X509Certificate } from 'node:crypto'

export function storeNetwork(mode: string, host: string | undefined, port: number, dir: string) {
  if (host === undefined) return { host: '127.0.0.1' }
  if (
    mode !== 'store' ||
    !isIPv4(host) ||
    !/^(127\.0\.0\.1$|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host)
  )
    throw Error('Invalid Store Host address')
  const cert = readFileSync(join(dir, 'server.crt'))
  const key = readFileSync(join(dir, 'server.key'))
  const leaf = new X509Certificate(cert)
  if (
    !leaf.checkIP(host) ||
    Date.now() < leaf.validFromDate.getTime() ||
    Date.now() >= leaf.validToDate.getTime()
  )
    throw Error('Invalid Store Host certificate')
  return { host, tls: { authority: host + (port === 443 ? '' : ':' + port), cert, key } }
}
// Only the isolated development store uses the credentials created by m9-pg.ps1.
export function localCloud(file: string, env: NodeJS.ProcessEnv) {
  if (['STORE', 'TOKEN', 'URL', 'GENERATION'].some((key) => env['DINEHALO_CLOUD_' + key] !== undefined))
    return 'explicit'
  if (!existsSync(file)) return 'missing'
  try {
    const { host } = JSON.parse(readFileSync(file, 'utf8'))
    if (typeof host !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(host))
      return 'invalid'
    env.DINEHALO_CLOUD_STORE = 'pine-garden'
    env.DINEHALO_CLOUD_URL = 'http://127.0.0.1:4389'
    env.DINEHALO_CLOUD_GENERATION = '1'
    env.DINEHALO_CLOUD_TOKEN = host
    return 'loaded'
  } catch {
    return 'invalid'
  }
}
export function config() {
  const root = fileURLToPath(new URL('../../../', import.meta.url))
  const env = join(root, '.env')
  if (existsSync(env)) process.loadEnvFile(env)
  const port = Number(process.env.STORE_PORT ?? 4310)
  const mode = process.env.DINEHALO_ENV ?? 'dev'
  if (
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535 ||
    !['demo', 'dev', 'identity', 'store', 'm7'].includes(mode)
  )
    throw Error('Invalid Store Core configuration')
  const approvalMode = process.env.DINEHALO_APPROVAL_MODE ?? 'relaxed'
  if (approvalMode !== 'relaxed' && approvalMode !== 'tiered' && approvalMode !== 'strict')
    throw Error('Invalid DINEHALO_APPROVAL_MODE')
  if (mode === 'm7') {
    const result = localCloud(join(root, '.local', 'cloud-dev.json'), process.env)
    if (result === 'loaded') console.log('已读取本工作树的模拟门店云端配置，连接状态请在设置中核对。')
    if (result === 'invalid')
      console.warn('云端开发配置无效，仍可本地营业。请检查 .local/cloud-dev.json。')
  }
  const dir = join(root, '.local', mode)
  const pointer = join(dir, 'active')
  const name = mode === 'demo' && existsSync(pointer) ? readFileSync(pointer, 'utf8').trim() : 'store'
  if (!/^[a-z0-9-]+$/.test(name)) throw Error('Invalid demo database name')
  const store = mode === 'store' || mode === 'm7'
  return {
    ...storeNetwork(mode, process.env.DINEHALO_TLS_HOST, port, dir),
    identityOnly: mode === 'identity',
    store,
    simulation: mode === 'm7',
    webRoot: store ? join(root, 'apps/pos/dist') : undefined,
    approvalMode,
    port,
    dbPath: join(dir, name + '.sqlite'),
    logPath: join(dir, 'logs', 'store.log'),
  } as const
}
