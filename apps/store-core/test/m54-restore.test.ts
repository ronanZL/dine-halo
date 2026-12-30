import { expect, it } from 'vitest'
import { copyFileSync, existsSync, writeFileSync } from 'node:fs'
import Database from 'better-sqlite3'
import { createServer } from '../src/server.ts'
import { newRestoreLab, backupLab, restoreLab } from '../src/platform/restore.ts'

it('L09 refuses online, wrong-key and interrupted restores without publishing a usable replacement', async () => {
  const lab = newRestoreLab()
  const app = await createServer({ dbPath: lab.original, store: true })
  try {
    const created = await app.inject({
      method: 'POST',
      url: '/api/identity',
      payload: { v: 1, action: 'setup', name: 'Demo owner', newPin: '0582', confirm: '0582' },
    })
    const cookie = created.cookies[0]!.name + '=' + created.cookies[0]!.value
    const login = await app.inject({
      method: 'POST',
      url: '/api/identity',
      headers: { cookie },
      payload: { v: 1, action: 'login', pin: '0582' },
    })
    const opened = await app.inject({
      method: 'POST',
      url: '/api/commands',
      headers: { cookie, authorization: 'Bearer ' + login.json().token, 'x-store-version': '1' },
      payload: { kind: 'openDay', commandId: 'day' },
    })
    expect(opened.json().ok).toBe(true)
    await expect(backupLab(lab)).rejects.toThrow('Stop Store Core')
  } finally {
    await app.close()
  }
  await backupLab(lab)
  await expect(restoreLab({ ...lab })).rejects.toThrow('Invalid rehearsal')
  for (const suffix of ['.identity-key', '.contact-key']) {
    writeFileSync(lab.backup + suffix, Buffer.alloc(32))
    await expect(restoreLab(lab)).rejects.toThrow(/key mismatch/i)
    expect(existsSync(lab.replacement)).toBe(false)
    copyFileSync(lab.original + suffix, lab.backup + suffix)
  }
  const sql = new Database(lab.backup)
  sql.exec(
    "CREATE TRIGGER fail BEFORE INSERT ON identity_audit WHEN NEW.action='restore' BEGIN SELECT RAISE(ABORT,'restore fault'); END",
  )
  sql.close()
  await expect(restoreLab(lab)).rejects.toThrow('restore fault')
  expect(existsSync(lab.replacement)).toBe(false)
  const retry = new Database(lab.backup)
  retry.exec('DROP TRIGGER fail')
  retry.close()
  const report = await restoreLab(lab)
  expect(report.missingCents).toBe(0)
  await expect(restoreLab(lab)).rejects.toThrow()
  for (const file of [lab.original, lab.backup, lab.replacement]) {
    const check = new Database(file, { readonly: true })
    try {
      expect(check.prepare('SELECT count(*) FROM identity_sessions').pluck().get()).toBe(
        file === lab.replacement ? 0 : 1,
      )
      expect(check.prepare('SELECT count(*) FROM days').pluck().get()).toBe(1)
    } finally {
      check.close()
    }
  }
})
