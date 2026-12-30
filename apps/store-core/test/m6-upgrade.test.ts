import { randomUUID } from 'node:crypto'
import Database from 'better-sqlite3'
import { Kysely, SqliteDialect } from 'kysely'
import { Migrator } from 'kysely/migration'
import { expect, it } from 'vitest'
import { initialize } from '../src/platform/database.ts'
import * as identity from '../src/platform/migrations/018-identity.ts'
import * as kitchen from '../src/platform/migrations/019-kitchen.ts'
import type { Schema } from '../src/platform/schema.ts'
import { fixture, legacyRows, migrations017, ok } from './upgrade-fixture.ts'

it('020 registers work sent during 019 and preserves reviewed tasks without printing', async () => {
  const { path, pickupId } = await make018()
  const sqlite = new Database(path)
  const db = new Kysely<Schema>({ dialect: new SqliteDialect({ database: sqlite }) })
  try {
    const { error } = await new Migrator({
      db,
      provider: {
        async getMigrations() {
          return { ...migrations017, '018_identity': identity, '019_kitchen': kitchen }
        },
      },
    }).migrateToLatest()
    if (error) throw error
    // A task issued on 019 has no entry in the one-time 018 review list.
    sqlite
      .prepare('DELETE FROM kitchen_legacy WHERE task_id IN (SELECT id FROM tasks WHERE order_id=?)')
      .run(pickupId)
    sqlite.exec("UPDATE kitchen_legacy SET reviewed_at=123,reviewer='a',reason='checked'")
  } finally {
    await db.destroy()
  }
  const upgraded = await initialize(path, true)
  try {
    expect(
      (
        await upgraded
          .selectFrom('kitchen_legacy')
          .select('reviewed_at')
          .orderBy('reviewed_at')
          .execute()
      ).map((r) => r.reviewed_at),
    ).toEqual([null, 123])
    expect(await upgraded.selectFrom('kitchen_jobs').selectAll().execute()).toEqual([])
  } finally {
    await upgraded.destroy()
  }
})
async function make018() {
  const { path, dayId, pickupId, pickupPortion, cash, receipt } = await fixture()
  const sqlite = new Database(path)
  const db = new Kysely<Schema>({ dialect: new SqliteDialect({ database: sqlite }) })
  try {
    sqlite.pragma('foreign_keys=ON')
    const { error } = await new Migrator({
      db,
      provider: {
        async getMigrations() {
          return { ...migrations017, '018_identity': identity }
        },
      },
    }).migrateToLatest()
    if (error) throw error
    const base = () => ({ dayId, terminal: 'POS-01', commandId: randomUUID() })
    const sent = await ok(db, {
      ...base(),
      kind: 'send',
      orderId: pickupId,
      version: 1,
      portionIds: [pickupPortion],
    })
    await ok(db, {
      ...base(),
      kind: 'cash',
      orderId: pickupId,
      version: 2,
      checkId: sent.checkId!,
      tendered: 2000,
    })
    const { entityId: orderId } = await ok(db, { ...base(), kind: 'seat', guests: 2, tableId: 'A03' })
    const { portionId } = await ok(db, {
      ...base(),
      orderId,
      kind: 'add',
      code: 'C12',
      revision: 1,
      version: 1,
      choices: ['egg', 'white'],
    })
    await ok(db, { ...base(), kind: 'send', orderId, version: 2, portionIds: [portionId!] })
    await ok(db, {
      ...base(),
      kind: 'editPortion',
      orderId,
      version: 3,
      portionId: portionId!,
      choices: ['egg', 'fried'],
      reason: 'fixture',
      seatNo: 1,
    })
    sqlite.exec(`
      INSERT INTO employees VALUES('a','A','owner',1,0,'demo-a'),('b','B','server',0,0,NULL);
      INSERT INTO identity_devices VALUES('desk','Desk','demo-device','{}');
      INSERT INTO identity_sessions VALUES('demo-session','desk','a',123);
      INSERT INTO identity_pairs VALUES('demo-code','Spare',123,'a');
      INSERT INTO identity_receipts VALUES('demo-id','demo-fingerprint','{}');
    `)
    expect(sqlite.prepare('SELECT collected FROM pickups WHERE order_id=?').get(pickupId)).toEqual({
      collected: null,
    })
    expect(sqlite.prepare('SELECT status FROM orders WHERE id=?').pluck().get(pickupId)).toBe('paid')
    expect(sqlite.prepare('SELECT status FROM orders WHERE id=?').pluck().get(orderId)).toBe('sent')
    return { path, cash, receipt, pickupId, orderId }
  } finally {
    await db.destroy()
  }
}

function identityRows(sql: Database.Database) {
  return [
    'id,name,role,active,temporary,pin FROM employees',
    '* FROM identity_devices',
    '* FROM identity_sessions',
    '* FROM identity_pairs',
    '* FROM identity_receipts',
  ].map((query) => sql.prepare('SELECT ' + query + ' ORDER BY 1').all())
}

it.each([false, true])('M6 A01/A02 upgrade 018 twice, registration fault = %s', async (fault) => {
  const { path, cash, receipt, pickupId, orderId } = await make018()
  const before = legacyRows(path)
  expect(before.tasks).toHaveLength(4)
  expect(before.kitchen_tickets).toHaveLength(1)
  const sql = new Database(path)
  try {
    const identities = identityRows(sql)
    const latest = () => sql.prepare('SELECT max(name) FROM kysely_migration').pluck().get()
    expect(latest()).toBe('018_identity')
    if (fault) {
      sql.exec(
        "CREATE TRIGGER fault BEFORE INSERT ON kysely_migration WHEN NEW.name='019_kitchen' BEGIN SELECT RAISE(ABORT,'registration fault'); END",
      )
      await expect(initialize(path, true).then((db) => db.destroy())).rejects.toThrow(
        'registration fault',
      )
      expect(latest()).toBe('018_identity')
      expect(
        sql.prepare("SELECT name FROM sqlite_master WHERE name='kitchen_legacy'").get(),
      ).toBeUndefined()
      expect(
        sql.prepare("SELECT name FROM pragma_table_info('employees') WHERE name='stations'").get(),
      ).toBeUndefined()
      expect(identityRows(sql)).toEqual(identities)
      expect(legacyRows(path)).toEqual(before)
      sql.exec('DROP TRIGGER fault')
    }
    const expected = sql
      .prepare(
        'SELECT id AS task_id, NULL AS reviewed_at, NULL AS reviewer, NULL AS reason FROM tasks WHERE order_id IN (?,?) ORDER BY id',
      )
      .all(pickupId, orderId)
    expect(expected).toHaveLength(2)
    for (let i = 0; i < 2; i++) {
      const upgraded = await initialize(path, true)
      try {
        expect(latest()).toBe('020_dispatch')
        expect(await ok(upgraded, cash)).toEqual(receipt)
        expect(sql.prepare('SELECT * FROM kitchen_legacy ORDER BY task_id').all()).toEqual(expected)
        expect(sql.prepare('SELECT stations FROM employees').pluck().all()).toEqual(['[]', '[]'])
        expect(identityRows(sql)).toEqual(identities)
        expect(legacyRows(path)).toEqual(before)
      } finally {
        await upgraded.destroy()
      }
    }
    sql.exec(
      "INSERT INTO employees VALUES ('k','K','kitchen',1,0,'demo-k','[\"wok\"]'),('e','E','expo',1,0,'demo-e','[]')",
    )
    expect(() => sql.exec("UPDATE employees SET stations='{}' WHERE id='k'")).toThrow('CHECK')
    expect(() => sql.exec("UPDATE employees SET role='unknown' WHERE id='e'")).toThrow('CHECK')
    expect(() => sql.exec('UPDATE kitchen_legacy SET reviewed_at=1')).toThrow('CHECK')
  } finally {
    sql.close()
  }
})
