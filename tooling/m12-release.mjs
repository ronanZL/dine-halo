import { createHash } from 'node:crypto'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  writeFileSync,
} from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'
import { spawnSync } from 'node:child_process'
const [mode, source, destination, expected, watermark] = process.argv.slice(2)
const root = resolve(source)
const local = (dir) => join(dir, '.local', 'store')
function digest(dir) {
  const hash = createHash('sha256')
  function walk(folder, prefix) {
    for (const e of readdirSync(folder, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name, 'en'),
    )) {
      if (e.isSymbolicLink() || e.name === '.local' || e.name === '.env')
        throw Error('Untrusted package content')
      const file = join(folder, e.name)
      if (e.isDirectory()) walk(file, prefix + e.name + '/')
      else if (e.isFile())
        hash.update(
          JSON.stringify([
            prefix + e.name,
            createHash('sha256').update(readFileSync(file)).digest('hex'),
          ]),
        )
      else throw Error('Invalid file')
    }
  }
  walk(dir, '')
  return hash.digest('hex')
}
if (mode === 'digest') console.log(digest(root))
else if (mode === 'restore') {
  if (
    !process.env.DINEHALO_BACKUP_KEY ||
    !Number.isSafeInteger(Number(watermark)) ||
    Number(watermark) < 0 ||
    process.env.DINEHALO_OLD_HOST !== 'isolated'
  )
    throw Error('Require isolated previous host, key and cloud watermark')
  const { restore } = await import(
    pathToFileURL(join(root, 'apps/store-core/dist/platform/backup.js')).href
  )
  const result = await restore(
    resolve(destination),
    resolve(expected),
    readFileSync(process.env.DINEHALO_BACKUP_KEY),
  )
  console.log({
    ...result,
    gap: Math.max(0, Number(watermark) - result.watermark),
    offlineTail: 'unknown',
    next: 'Reconcile payments, rotate cloud generation and pair again before reopening',
  })
} else if (mode === 'install' || mode === 'upgrade') {
  const target = resolve(destination)
  const rollback = target + '.previous'
  if (mode === 'upgrade' && !existsSync(target) && existsSync(rollback)) renameSync(rollback, target)
  if (existsSync(target) !== (mode === 'upgrade') || existsSync(rollback) || digest(root) !== expected)
    throw Error('Verify source digest and target state')
  const parent = dirname(target)
  mkdirSync(parent, { recursive: true })
  const stage = mkdtempSync(join(parent, 'candidate-'))
  cpSync(root, stage, { recursive: true })
  if (digest(stage) !== expected) throw Error('Transfer failed')
  const modulePath = join(stage, 'apps/store-core/dist')
  if (mode === 'upgrade') {
    const Database = createRequire(join(modulePath, 'main.js'))('better-sqlite3')
    const dbPath = join(local(target), 'store.sqlite')
    const { acquireStoreInstance } = await import(
      pathToFileURL(join(modulePath, 'platform/store-instance.js')).href
    )
    const unlock = acquireStoreInstance(dbPath)
    try {
      const db = new Database(dbPath, { fileMustExist: true, timeout: 500 })
      try {
        if (
          !db.prepare("SELECT value FROM m12_config WHERE key='maintenance'").pluck().get() ||
          db.prepare('select 1 from days where closed is null').get()
        )
          throw Error('Close store and enter maintenance')
        db.pragma('wal_checkpoint(TRUNCATE)')
      } finally {
        db.close()
      }
      cpSync(local(target), local(stage), {
        recursive: true,
        filter: (path) => !path.endsWith('.host-lock.sqlite'),
      })
    } finally {
      unlock()
    }
  }
  mkdirSync(join(local(stage), 'logs'), { recursive: true })
  const probe = spawnSync(
    join(stage, 'runtime/node.exe'),
    [
      '-e',
      `
import {createServer} from './apps/store-core/dist/server.js'
import {config} from './apps/store-core/dist/config.js'
const app=await createServer(config())
try{
if(!(await app.inject('/api/health')).json().ok)throw Error('Failed health check')
}finally{await app.close()}
`,
    ],
    {
      cwd: stage,
      timeout: 45000,
      stdio: 'inherit',
      env: { ...process.env, DINEHALO_ENV: 'store', DINEHALO_TLS_HOST: undefined },
    },
  )
  if (probe.status !== 0) throw Error('Candidate failed, old version preserved')
  writeFileSync(join(stage, 'release.sha256'), expected)
  if (mode === 'upgrade') renameSync(target, rollback)
  try {
    renameSync(stage, target)
  } catch (error) {
    if (mode === 'upgrade' && !existsSync(target)) renameSync(rollback, target)
    throw error
  }
  console.log('Verified', target)
} else throw Error('Use digest/install/upgrade/restore')
