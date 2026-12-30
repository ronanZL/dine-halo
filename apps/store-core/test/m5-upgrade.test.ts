import { randomUUID } from 'node:crypto'
import { copyFileSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import Database from 'better-sqlite3'
import { expect, it } from 'vitest'
import { demoManager } from '@dinehalo/contracts'
import { initialize } from '../src/platform/database.ts'
import { connect } from '../src/platform/client.ts'
import { accessContact, initContacts, contactsEnabled } from '../src/platform/contacts.ts'
import { fixture, legacyRows, ok, phone, testDirectory } from './upgrade-fixture.ts'

it.each(['missing', 'wrong'])(
  'L04 identity Worker rejects a %s contact key and starts with the matching backup',
  async (mode) => {
    const { source, path } = await fixture()
    const before = legacyRows(source)
    const file = path + '.contact-key'
    const wrong = Buffer.alloc(32)
    if (mode === 'wrong') writeFileSync(file, wrong, { flag: 'wx' })
    const blocked = connect(path, 'relaxed', true)
    try {
      await expect(blocked.call({ kind: 'health' })).rejects.toThrow(/contact/i)
    } finally {
      await blocked.close()
    }
    if (mode === 'wrong') expect(readFileSync(file).equals(wrong)).toBe(true)
    else expect(existsSync(file)).toBe(false)
    expect(legacyRows(path)).toEqual(before)
    copyFileSync(source + '.contact-key', file)
    const recovered = connect(path, 'relaxed', true)
    try {
      expect(await recovered.call({ kind: 'health' })).toBe(true)
      const reply = await recovered.call({
        kind: 'identity',
        commandId: randomUUID(),
        device: '',
        token: '',
        input: { action: 'status', v: 1 },
      })
      expect(reply.result.ok).toBe(true)
    } finally {
      await recovered.close()
    }
    expect(legacyRows(path)).toEqual(before)
  },
)

it('L04 017 demo wrong contact key disables decryption without replacing the key or changing balances', async () => {
  const { source, path } = await fixture()
  const before = legacyRows(source)
  const keyFile = path + '.contact-key'
  const mismatched = Buffer.alloc(32)
  writeFileSync(keyFile, mismatched, { flag: 'wx' })
  const db = await initialize(path)
  try {
    await initContacts(db, path)
    expect(contactsEnabled()).toBe(false)
    expect(readFileSync(keyFile).equals(mismatched)).toBe(true)
    expect(legacyRows(path)).toEqual(before)
  } finally {
    await db.destroy()
  }
})

const tables = [
  'identity_config',
  'employees',
  'identity_devices',
  'identity_sessions',
  'identity_reserved',
  'identity_pairs',
  'identity_receipts',
  'identity_audit',
]
it('I01 identity-only startup skips demo seeding and rejects a return to demo after setup', async () => {
  const fresh = testDirectory() + '/empty.sqlite'
  const db = await initialize(fresh, true)
  try {
    verifyIdentity(fresh)
    expect(await db.selectFrom('stores').selectAll().execute()).toEqual([])
    await db
      .insertInto('identity_config')
      .values({ id: 1, length: 4, key_check: 'fixture', recovery: 'fixture' })
      .execute()
  } finally {
    await db.destroy()
  }
  await expect(initialize(fresh).then((db) => db.destroy())).rejects.toThrow('identity')
  const reopened = await initialize(fresh, true)
  try {
    expect(await reopened.selectFrom('stores').selectAll().execute()).toEqual([])
  } finally {
    await reopened.destroy()
  }
})
function verifyIdentity(path: string) {
  const sql = new Database(path, { readonly: true })
  try {
    expect(sql.prepare('SELECT max(name) FROM kysely_migration').pluck().get()).toBe('021_payments')
    for (const table of tables)
      expect(
        sql
          .prepare('SELECT count(*) FROM ' + table)
          .pluck()
          .get(),
      ).toBe(0)
  } finally {
    sql.close()
  }
}

it('I06 SQLite rejects duplicate PINs, invalid device state and multiple active sessions', async () => {
  const path = testDirectory() + '/constraints.sqlite'
  await (await initialize(path, true)).destroy()
  const sql = new Database(path)
  try {
    sql.pragma('foreign_keys=ON')
    sql.exec(`
      INSERT INTO employees(id,name,role,active,temporary,pin) VALUES('a','A','server',1,0,'fixture-a'),('b','B','server',1,0,'fixture-b');
      INSERT INTO identity_devices VALUES('x','X','fixture-x','{}'),('y','Y','fixture-y','{}');
      INSERT INTO identity_sessions VALUES('session-a','x','a',1);
    `)
    expect(() => sql.exec("UPDATE employees SET pin='fixture-a' WHERE id='b'")).toThrow('UNIQUE')
    expect(() => sql.exec("UPDATE identity_devices SET limits='invalid'")).toThrow('CHECK')
    const insert = sql.prepare('INSERT INTO identity_sessions VALUES(?,?,?,1)')
    expect(() => insert.run('second', 'x', 'b')).toThrow('UNIQUE')
    expect(() => insert.run('second', 'y', 'a')).toThrow('UNIQUE')
    expect(() => insert.run('second', 'y', 'missing')).toThrow('FOREIGN KEY')
  } finally {
    sql.close()
  }
})

it('L04 failed 018 registration rolls back all identity tables, retries with no replacement for missing key', async () => {
  const { source, path } = await fixture()
  const before = legacyRows(source)
  const sql = new Database(path)
  try {
    sql.exec(
      "CREATE TRIGGER fault BEFORE INSERT ON kysely_migration WHEN NEW.name='018_identity' BEGIN SELECT RAISE(ABORT,'registration fault'); END",
    )
    await expect(initialize(path).then((db) => db.destroy())).rejects.toThrow('registration fault')
    expect(sql.prepare('SELECT max(name) FROM kysely_migration').pluck().get()).toBe('017_settlements')
    for (const table of tables)
      expect(sql.prepare('SELECT name FROM sqlite_master WHERE name=?').get(table)).toBeUndefined()
    expect(legacyRows(path)).toEqual(before)
    sql.exec('DROP TRIGGER fault')
  } finally {
    sql.close()
  }
  const db = await initialize(path)
  try {
    verifyIdentity(path)
    await initContacts(db, path)
    expect(contactsEnabled()).toBe(false)
    expect(existsSync(path + '.contact-key')).toBe(false)
    expect(legacyRows(path)).toEqual(before)
  } finally {
    await db.destroy()
  }
})

it('L04 017 to 018 preserves sealed cash, replay, tasks and encrypted contacts on an isolated backup', async () => {
  const { source, path, cash, receipt, pickupId } = await fixture()
  copyFileSync(source + '.contact-key', path + '.contact-key')
  const before = legacyRows(source)
  expect(before.tasks).toHaveLength(2)
  expect(before.stock_debits).toHaveLength(2)
  expect(before.stock_pools).toContainEqual(
    expect.objectContaining({ id: 'general-tso', remaining: 18 }),
  )
  expect(before.payments).toHaveLength(1)
  expect(before.contacts).toHaveLength(1)
  expect(JSON.stringify(before)).not.toContain(phone)
  const db = await initialize(path)
  try {
    verifyIdentity(path)
    await initContacts(db, path)
    expect(contactsEnabled()).toBe(true)
    expect(await ok(db, cash)).toEqual(receipt)
    expect(legacyRows(path)).toEqual(before)
    const query = {
      terminal: 'POS-01',
      action: 'view',
      orderId: pickupId,
      version: 1,
      approvedBy: demoManager,
    } as const
    expect(await accessContact(db, query, randomUUID())).toEqual({ phone })
    expect(readFileSync(path + '.contact-key').equals(readFileSync(source + '.contact-key'))).toBe(true)
  } finally {
    await db.destroy()
  }
  expect(legacyRows(source)).toEqual(before)
})
