import { it, expect } from 'vitest'
import { randomUUID, randomBytes } from 'node:crypto'
import { join, resolve } from 'node:path'
import { mkdirSync, mkdtempSync, appendFileSync, writeFileSync } from 'node:fs'
import Database from 'better-sqlite3'
import { initContacts } from '../src/platform/contacts.ts'
import { initialize } from '../src/platform/database.ts'
import { m12 } from '../src/modules/m12/index.ts'
import { backup, restore } from '../src/platform/backup.ts'
function temp() {
  mkdirSync('.local/test', { recursive: true })
  return mkdtempSync(resolve('.local/test/m12-'))
}
it('M12 subscription replay, scoped and revocable diagnostics, maintenance gate', async () => {
  const db = await initialize(join(temp(), 'store.sqlite'))
  const ctx = { actor: 'owner', terminal: 'POS-A', role: 'owner' as const, requestId: randomUUID() }
  const call = (action: string, value = '', id = randomUUID()) => m12(db, { action, value, id }, ctx)
  try {
    const id = randomUUID()
    expect((await call('stage', 'dispatch')).status).toBe(200)
    expect((await call('board')).body).toMatchObject({ layout: 'shift', next: 'dispatch' })
    expect((await call('apply')).status).toBe(409)
    await call('prepare')
    expect((await call('apply')).status).toBe(200)
    expect((await call('board')).body).toMatchObject({ layout: 'dispatch' })
    expect((await call('rollback')).status).toBe(200)
    expect((await call('board')).body).toMatchObject({ layout: 'shift' })
    await call('release')
    const first = await call('renew', '30', id)
    expect(first.status).toBe(200)
    expect(await call('renew', '30', id)).toEqual(first)
    expect((await call('renew', '90', id)).status).toBe(409)
    expect((await call('inspect', 'T-1')).status).toBe(409)
    expect((await call('grant', 'T-1')).status).toBe(200)
    expect((await call('inspect', 'T-2')).status).toBe(409)
    expect((await call('inspect', 'T-1')).body).not.toHaveProperty('actor')
    await call('revoke', 'T-1')
    expect((await call('inspect', 'T-1')).status).toBe(409)
    expect((await m12(db, { action: 'board' }, { ...ctx, role: 'cashier' })).status).toBe(403)
  } finally {
    await db.destroy()
  }
})
it('M12 verified online copy, wrong key and corruption, fresh replacement without sessions', async () => {
  const dir = temp(),
    path = join(dir, 'store.sqlite'),
    key = randomBytes(32)
  const db = await initialize(path)
  try {
    for (const suffix of ['.identity-key', '.contact-key']) writeFileSync(path + suffix, randomBytes(32))
    await initContacts(db, path)
    const copy = await backup(path, join(dir, 'vault'), key)
    writeFileSync(path + '.contact-key', randomBytes(32))
    await expect(backup(path, join(dir, 'vault'), key)).rejects.toThrow()
    await expect(restore(copy.file, join(dir, 'bad'), randomBytes(32))).rejects.toThrow()
    const target = join(dir, 'new')
    const report = await restore(copy.file, target, key)
    expect(report.cutoff).toEqual(copy.cutoff)
    const check = new Database(join(target, 'store.sqlite'))
    expect(check.prepare('SELECT * FROM identity_sessions').all()).toEqual([])
    check.close()
    await expect(restore(copy.file, target, key)).rejects.toThrow()
    appendFileSync(copy.file, 'x')
    await expect(restore(copy.file, join(dir, 'broken'), key)).rejects.toThrow()
  } finally {
    await db.destroy()
  }
})
