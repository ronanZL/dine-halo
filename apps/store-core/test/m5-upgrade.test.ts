import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, copyFileSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import Database from 'better-sqlite3'
import { Kysely, SqliteDialect } from 'kysely'
import { Migrator } from 'kysely/migration'
import { expect, it } from 'vitest'
import { demoManager, type Command } from '@dinehalo/contracts'
import { localMinute } from '@dinehalo/domain-primitives'
import { execute } from '../src/platform/commands.ts'
import { initialize } from '../src/platform/database.ts'
import { connect } from '../src/platform/client.ts'
import { accessContact, initContacts, contactsEnabled } from '../src/platform/contacts.ts'
import { seedDemo } from '../src/platform/demo.ts'
import { snapshot } from '../src/queries.ts'
import type { Schema, DB } from '../src/platform/schema.ts'
import * as settlements from '../src/platform/migrations/017-settlements.ts'
import * as splits from '../src/platform/migrations/016-splits.ts'
import * as groups from '../src/platform/migrations/015-groups.ts'
import * as service from '../src/platform/migrations/014-service.ts'
import * as floor from '../src/platform/migrations/013-floor.ts'
import * as foundation from '../src/platform/migrations/012-foundation.ts'
import * as quality from '../src/platform/migrations/011-quality.ts'
import * as local from '../src/platform/migrations/001-local.ts'
import * as portions from '../src/platform/migrations/002-portions.ts'
import * as batches from '../src/platform/migrations/003-batches.ts'
import * as adjustments from '../src/platform/migrations/004-adjustments.ts'
import * as settings from '../src/platform/migrations/010-settings.ts'
import * as contacts from '../src/platform/migrations/009-contacts.ts'
import * as pickup from '../src/platform/migrations/008-pickup.ts'
import * as quick from '../src/platform/migrations/007-quick.ts'
import * as menu from '../src/platform/migrations/006-menu.ts'
import * as holds from '../src/platform/migrations/005-holds.ts'

const phone = '2125550138'
const zone = 'America/New_York'
const base = () => ({ commandId: randomUUID(), terminal: 'POS-01' })
async function ok(db: DB, command: Command) {
  const response = await execute(db, command, randomUUID(), 'relaxed')
  if (!response.ok) throw Error(response.error.code)
  return response.result
}

// Pin the provider to M4. Future migrations must never run on the source.
async function make017(path: string) {
  const sqlite = new Database(path)
  const db = new Kysely<Schema>({ dialect: new SqliteDialect({ database: sqlite }) })
  try {
    sqlite.pragma('journal_mode=WAL')
    sqlite.pragma('foreign_keys=ON')
    const { error } = await new Migrator({
      db,
      disableTransactions: true,
      provider: {
        async getMigrations() {
          return {
            '001_local': local,
            '002_portions': portions,
            '003_batches': batches,
            '004_adjustments': adjustments,
            '005_holds': holds,
            '006_menu': menu,
            '007_quick': quick,
            '008_pickup': pickup,
            '009_contacts': contacts,
            '010_settings': settings,
            '011_quality': quality,
            '012_foundation': foundation,
            '013_floor': floor,
            '014_service': service,
            '015_groups': groups,
            '016_splits': splits,
            '017_settlements': settlements,
          }
        },
      },
    }).migrateToLatest()
    if (error) throw error
    await db.transaction().execute(seedDemo)
    await initContacts(db, path)
    const run = (command: Command) => ok(db, command)
    const state = () => db.transaction().execute((tx) => snapshot(tx, 'relaxed'))
    await run({ ...base(), kind: 'clearMode', mode: 'auto', version: (await state()).dining!.version })
    const dayId = (await run({ ...base(), kind: 'openDay' })).entityId
    const orderId = (await run({ ...base(), kind: 'seat', guests: 2, tableId: 'A03', dayId })).entityId
    const ref = { dayId, orderId }
    const add = (version: number, choices: string[]) =>
      run({ ...base(), ...ref, kind: 'add', code: 'C12', revision: 1, version, choices })
    const first = await add(1, ['egg', 'white'])
    const second = await add(2, ['hot', 'fried'])
    const sent = await run({
      ...base(),
      ...ref,
      version: 3,
      kind: 'send',
      portionIds: [first.portionId!, second.portionId!],
    })
    const cash = {
      ...base(),
      ...ref,
      version: 4,
      kind: 'cash',
      checkId: sent.checkId!,
      tendered: 3000,
    } as const
    const receipt = await run(cash)
    expect(receipt.change).toBe(260)
    await run({ ...base(), kind: 'closeDay', dayId })
    expect((await state()).days[0]?.report).toMatchObject({
      orders: 1,
      net: 2740,
      tendered: 3000,
      change: 260,
    })

    // Leave an encrypted, outstanding reservation in a second batch.
    const cutoff = (Number(localMinute(new Date(), zone).slice(11, 13)) + 12) % 24
    sqlite.prepare('UPDATE stores SET cutoff=?').run(cutoff)
    const next = (await run({ ...base(), kind: 'openDay' })).entityId
    const sealed = await accessContact(db, { terminal: 'POS-01', action: 'seal', phone }, randomUUID())
    if (!('token' in sealed) || !sealed.token) throw Error('Cannot seal fixture contact')
    const reservation = await run({
      ...base(),
      kind: 'quick',
      mode: 'toGo',
      dayId: next,
      code: 'D12',
      revision: 1,
      choices: [],
      reservation: {
        name: 'Demo Chen',
        source: 'phone',
        token: sealed.token,
        due: localMinute(new Date(Date.now() + 1200000), zone),
      },
    })
    return { cash, receipt, pickupId: reservation.entityId }
  } finally {
    await db.destroy()
  }
}

function legacyRows(path: string) {
  const db = new Database(path, { readonly: true })
  try {
    expect(db.pragma('integrity_check', { simple: true })).toBe('ok')
    expect(db.pragma('foreign_key_check')).toEqual([])
    const rows = (table: string) => db.prepare('SELECT * FROM ' + table + ' ORDER BY rowid').all()
    return Object.fromEntries(
      [
        'days',
        'day_context',
        'orders',
        'portions',
        'checks',
        'payments',
        'payment_allocations',
        'payment_service',
        'check_allocations',
        'stock_pools',
        'stock_debits',
        'task_service',
        'portion_service',
        'commands',
        'audit',
        'tasks',
        'contact_store',
        'contacts',
        'pickups',
      ].map((table) => [table, rows(table)]),
    )
  } finally {
    db.close()
  }
}

function testDirectory() {
  const root = fileURLToPath(new URL('../../../.local/test/', import.meta.url))
  mkdirSync(root, { recursive: true })
  return mkdtempSync(root + 'm5-upgrade-')
}

async function fixture() {
  const dir = testDirectory()
  const source = dir + '/017.sqlite'
  const path = dir + '/copy.sqlite'
  const input = await make017(source)
  const db = new Database(source, { readonly: true })
  try {
    expect(db.prepare('SELECT max(name) FROM kysely_migration').pluck().get()).toBe('017_settlements')
    await db.backup(path)
  } finally {
    db.close()
  }
  return { ...input, source, path }
}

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
    verify018(fresh)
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
function verify018(path: string) {
  const sql = new Database(path, { readonly: true })
  try {
    expect(sql.prepare('SELECT max(name) FROM kysely_migration').pluck().get()).toBe('018_identity')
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
      INSERT INTO employees VALUES('a','A','server',1,0,'fixture-a'),('b','B','server',1,0,'fixture-b');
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
    verify018(path)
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
    verify018(path)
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
