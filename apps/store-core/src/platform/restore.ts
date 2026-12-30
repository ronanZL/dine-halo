import { randomUUID } from 'node:crypto'
import { constants, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import Database from 'better-sqlite3'
import { identityKey } from '../modules/sessions/index.ts'
import { initContacts, contactsEnabled } from './contacts.ts'
import { initialize } from './database.ts'

// Offline rehearsal only. Accept no paths or externally supplied store data.
type Lab = Readonly<{ original: string; backup: string; replacement: string }>
const labs = new WeakSet<Lab>()

export function newRestoreLab(): Lab {
  const root = fileURLToPath(new URL('../../../../.local/test/', import.meta.url))
  mkdirSync(root, { recursive: true })
  const dir = mkdtempSync(join(root, 'm5-restore-'))
  const lab = Object.freeze({
    original: join(dir, 'original.sqlite'),
    backup: join(dir, 'backup.sqlite'),
    replacement: join(dir, 'replacement.sqlite'),
  })
  labs.add(lab)
  return lab
}

function inspect(path: string) {
  if (existsSync(path + '-wal') || existsSync(path + '-journal'))
    throw Error('Stop Store Core before rehearsal')
  for (const suffix of ['', '.identity-key', '.contact-key']) {
    const file = lstatSync(path + suffix)
    if (!file.isFile() || file.nlink !== 1) throw Error('Invalid lab file')
  }
  // A read-only WAL connection may leave -wal/-shm behind even after close.
  const db = new Database(path, { fileMustExist: true })
  try {
    db.pragma('query_only=ON')
    if (
      db.pragma('integrity_check', { simple: true }) !== 'ok' ||
      db.prepare('PRAGMA foreign_key_check').get()
    )
      throw Error('Invalid backup')
    if (
      !db.prepare('SELECT id FROM identity_config').get() ||
      !db.prepare('SELECT id FROM contact_store').get()
    )
      throw Error('Expected initialized store')
    const cutoff = db.prepare('SELECT seq,at FROM audit ORDER BY seq DESC LIMIT 1').get() as
      { seq: number; at: string } | undefined
    if (!cutoff) throw Error('Missing audit checkpoint')
    const payments = db
      .prepare('SELECT id,paid FROM payments UNION ALL SELECT id,paid FROM settlements')
      .all() as { id: string; paid: number }[]
    return { cutoff, payments }
  } finally {
    db.close()
  }
}

function copyOffline(source: string, destination: string) {
  // Both the worker and the read-only verification handle have closed. Never overwrite.
  for (const suffix of ['.identity-key', '.contact-key', ''])
    copyFileSync(source + suffix, destination + suffix, constants.COPYFILE_EXCL)
}

export async function backupLab(lab: Lab) {
  if (!labs.has(lab)) throw Error('Invalid rehearsal')
  const { cutoff } = inspect(lab.original)
  copyOffline(lab.original, lab.backup)
  return cutoff
}

export async function restoreLab(lab: Lab) {
  if (!labs.has(lab)) throw Error('Invalid rehearsal')
  const stopped = inspect(lab.original)
  const backup = inspect(lab.backup)
  const ids = new Set(backup.payments.map((row) => row.id))
  const gap = stopped.payments.filter((row) => !ids.has(row.id))
  const stage = join(mkdtempSync(join(dirname(lab.original), 'staging-')), 'store.sqlite')
  copyOffline(lab.backup, stage)
  const db = await initialize(stage, true)
  try {
    await identityKey(db, stage)
    await initContacts(db, stage)
    if (!contactsEnabled()) throw Error('Contact key mismatch')
    await db.transaction().execute(async (tx) => {
      await tx.deleteFrom('identity_sessions').execute()
      await tx.deleteFrom('identity_pairs').execute()
      const devices = await tx.selectFrom('identity_devices').select(['id', 'limits']).execute()
      for (const device of devices) {
        const limits = JSON.parse(device.limits)
        delete limits.issued
        delete limits.sessionSeconds
        limits.revoked = true
        await tx
          .updateTable('identity_devices')
          .set({ secret: randomUUID(), limits: JSON.stringify(limits) })
          .where('id', '=', device.id)
          .execute()
      }
      await tx
        .insertInto('identity_audit')
        .values({
          at: Date.now(),
          actor: 'offline',
          target: 'replacement',
          device: '',
          success: 1,
          action: 'restore',
          detail: JSON.stringify({ cutoff: backup.cutoff, devices: devices.length }),
        })
        .execute()
    })
  } finally {
    await db.destroy()
  }
  inspect(stage)
  copyOffline(stage, lab.replacement)
  return {
    path: lab.replacement,
    cutoff: backup.cutoff,
    stoppedAt: stopped.cutoff,
    missingPayments: gap.length,
    missingCents: gap.reduce((n, row) => n + row.paid, 0),
  }
}
