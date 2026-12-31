import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  randomUUID,
  createHash,
  createHmac,
} from 'node:crypto'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  writeFileSync,
  rmSync,
  existsSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import Database from 'better-sqlite3'
function inspect(path: string) {
  const db = new Database(path, { readonly: true, fileMustExist: true })
  try {
    if (
      db.pragma('integrity_check', { simple: true }) !== 'ok' ||
      db.prepare('pragma foreign_key_check').get()
    )
      throw Error('Invalid backup')
    return db
      .prepare(
        `select coalesce(max(seq),0) cutoff,(select max(name) from kysely_migration) version,(select coalesce(max(seq),0) from m9_events) watermark,(select max(closed) from days) closed,(select max(at) from (select at from payments union all select at from settlements union all select body->>'at' from m7_ops where body->>'status'='succeeded' and body->>'action'='charge')) lastPayment from audit`,
      )
      .get() as {
      cutoff: number
      version: string
      watermark: number
      closed: string | null
      lastPayment: string | null
    }
  } finally {
    db.close()
  }
}
function unpack(bytes: Buffer, key: Buffer) {
  const d = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12))
  d.setAuthTag(bytes.subarray(12, 28))
  return Buffer.concat([d.update(bytes.subarray(28)), d.final()])
}
export async function backup(path: string, vault: string, key: Buffer) {
  mkdirSync(vault, { recursive: true })
  const temp = mkdtempSync(join(dirname(path), 'snapshot-'))
  const copy = join(temp, 'store.sqlite')
  try {
    const db = new Database(path, { readonly: true, fileMustExist: true })
    try {
      await db.backup(copy)
    } finally {
      db.close()
    }
    const info = inspect(copy)
    const keys = ['.identity-key', '.contact-key'].map((s) => readFileSync(path + s))
    if (keys.some((k) => k.length !== 32)) throw Error('Incomplete keys')
    const verify = new Database(copy, { readonly: true })
    try {
      const identity = verify.prepare('select key_check from identity_config').pluck().get()
      if (identity && identity !== createHmac('sha256', keys[0]!).update('identity\0v1').digest('hex'))
        throw Error('Wrong identity key')
      const marker = verify.prepare('select check_value from contact_store').pluck().get()
      if (typeof marker === 'string') {
        const buf = Buffer.from(marker, 'base64url')
        const d = createDecipheriv('aes-256-gcm', keys[1]!, buf.subarray(0, 12))
        d.setAAD(Buffer.from('check'))
        d.setAuthTag(buf.subarray(12, 28))
        if (Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString() !== 'contact')
          throw Error('Wrong contact key')
      }
    } finally {
      verify.close()
    }
    const raw = Buffer.concat([...keys, readFileSync(copy)])
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', key, iv)
    const data = Buffer.concat([cipher.update(raw), cipher.final()])
    const file = join(vault, Date.now() + '-' + randomUUID() + '.dh')
    const tmp = file + '.partial'
    writeFileSync(tmp, Buffer.concat([iv, cipher.getAuthTag(), data]), { flag: 'wx', mode: 0o600 })
    const bytes = readFileSync(tmp)
    if (!unpack(bytes, key).equals(raw)) throw Error('Read-back mismatch')
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    renameSync(tmp, file)
    return { ...info, file, sha256 }
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}
export async function restore(file: string, target: string, key: Buffer) {
  if (existsSync(target)) throw Error('Fresh destination required')
  const raw = unpack(readFileSync(file), key)
  const dir = mkdtempSync(join(dirname(target), 'recovery-'))
  try {
    const path = join(dir, 'store.sqlite')
    for (const [suffix, data] of [
      ['', raw.subarray(64)],
      ['.identity-key', raw.subarray(0, 32)],
      ['.contact-key', raw.subarray(32, 64)],
    ] as const)
      writeFileSync(path + suffix, data, { flag: 'wx', mode: 0o600 })
    const info = inspect(path)
    const db = new Database(path)
    try {
      db.transaction(() => {
        db.exec(`DELETE FROM identity_sessions;DELETE FROM identity_pairs;DELETE FROM identity_receipts;
UPDATE identity_devices SET secret=hex(randomblob(32)),limits=json_set(json_remove(limits,'$.issued','$.sessionSeconds'),'$.revoked',json('true'));
UPDATE kitchen_jobs SET status='unknown',detail='restore' WHERE status IN ('pending','sending','unsent');
DELETE FROM m12_config WHERE key IN ('ticket','until','restart');
INSERT OR REPLACE INTO m12_config VALUES('maintenance','restore');
UPDATE m9_store SET active=0;`)
        db.prepare(
          "INSERT INTO identity_audit(at,actor,target,device,success,action,detail) VALUES(?,'offline','replacement','',1,'restore',?)",
        ).run(Date.now(), JSON.stringify(info))
      })()
    } finally {
      db.close()
    }
    renameSync(dir, target)
    return info
  } catch (error) {
    rmSync(dir, { recursive: true, force: true })
    throw error
  }
}
export function schedule(path: string) {
  const db = new Database(path, { fileMustExist: true })
  const dir = dirname(path)
  const local = join(dir, 'backups')
  let busy: Promise<void> | undefined
  let recent: Awaited<ReturnType<typeof backup>> | undefined
  let remotePending = false
  let last = 0,
    remote = 0,
    closed: string | null = null
  async function tick() {
    const now = Date.now()
    try {
      const latest = db.prepare('SELECT max(closed) FROM days').pluck().get() as string | null
      const vault = process.env.DINEHALO_OBJECT_DIR
      if (
        last + 900000 > now &&
        latest === closed &&
        (!vault || (!remotePending && remote + 3600000 > now))
      )
        return
      const keyPath = process.env.DINEHALO_BACKUP_KEY ?? join(dir, 'backup.key')
      if (!existsSync(keyPath) && !existsSync(local) && !process.env.DINEHALO_BACKUP_KEY)
        writeFileSync(keyPath, randomBytes(32), { flag: 'wx', mode: 0o600 })
      const key = readFileSync(keyPath)
      if (!recent || last + 900000 <= now || latest !== closed) {
        recent = await backup(path, local, key)
        remotePending = remotePending || latest !== closed
        closed = recent.closed
        last = now
      }
      if (vault && (remote + 3600000 <= now || remotePending)) {
        await backup(path, vault, key)
        remote = now
        remotePending = false
      }
      db.prepare("INSERT OR REPLACE INTO m12_config VALUES('backup',?)").run(
        JSON.stringify({ ...recent, file: undefined, at: last, remote }),
      )
    } catch {
      console.error('Store backup failed')
      try {
        db.prepare("INSERT OR REPLACE INTO m12_config VALUES('backup','failed')").run()
      } catch {
        console.error('Cannot persist backup alarm')
      }
    }
  }
  function poll() {
    busy ??= tick().finally(() => {
      busy = undefined
    })
  }
  poll()
  const timer = setInterval(poll, 30000)
  return async () => {
    clearInterval(timer)
    await busy
    db.close()
  }
}
