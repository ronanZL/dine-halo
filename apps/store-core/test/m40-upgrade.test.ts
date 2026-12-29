import { createHash } from 'node:crypto'
import { copyFileSync } from 'node:fs'
import Database from 'better-sqlite3'
import { Kysely, SqliteDialect } from 'kysely'
import { Migrator } from 'kysely/migration'
import { expect, it } from 'vitest'
import { initialize } from '../src/platform/database.ts'
import { initContacts, saveContact } from '../src/platform/contacts.ts'
import type { Schema } from '../src/platform/schema.ts'
import * as local from '../src/platform/migrations/001-local.ts'
import * as portions from '../src/platform/migrations/002-portions.ts'
import * as batches from '../src/platform/migrations/003-batches.ts'
import * as adjustments from '../src/platform/migrations/004-adjustments.ts'
import * as holds from '../src/platform/migrations/005-holds.ts'
import * as menu from '../src/platform/migrations/006-menu.ts'
import * as quick from '../src/platform/migrations/007-quick.ts'
import * as pickup from '../src/platform/migrations/008-pickup.ts'
import * as contacts from '../src/platform/migrations/009-contacts.ts'
import * as settings from '../src/platform/migrations/010-settings.ts'
import * as quality from '../src/platform/migrations/011-quality.ts'
import * as foundation from '../src/platform/migrations/012-foundation.ts'
import * as floor from '../src/platform/migrations/013-floor.ts'
import * as service from '../src/platform/migrations/014-service.ts'
import * as groups from '../src/platform/migrations/015-groups.ts'
import * as splits from '../src/platform/migrations/016-splits.ts'
import { autoClear, app, base, close, fail, file, ok, restart, state, useFixture } from './harness.ts'
import { makeM1, oldReceipt, oldReport, oldSend } from './m1-fixture.ts'

const legacyCash = {
  terminal: 'POS-01',
  commandId: 'cash3',
  dayId: 'd2',
  orderId: 'o3',
  version: 3,
  kind: 'cash',
  tendered: 1500,
  checkId: 'check3',
} as const
const cashReceipt = { entityId: 'o3', version: 4, change: 201, paymentId: 'pay3', checkId: 'check3' }

// Build a genuine 011 database. Never simulate an old database by dropping the new tables.
async function make011(
  path: string,
  upgradeTo?: '013_floor' | '014_service' | '015_groups' | '016_splits',
) {
  await makeM1(path, 'same')
  const sqlite = new Database(path)
  const db = new Kysely<Schema>({ dialect: new SqliteDialect({ database: sqlite }) })
  try {
    const migrator = new Migrator({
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
          }
        },
      },
    })
    const { error } = await migrator.migrateTo('011_quality')
    if (error) throw error
    await initContacts(db, path)
    sqlite.exec(`
      INSERT INTO stock_pools(id,remaining) VALUES('general-tso',17);
      INSERT INTO stock_links VALUES('C12','general-tso');
      INSERT INTO commands VALUES('send2','fixture','{}'),('send3','fixture','{}'),('void','fixture','{}');
      INSERT INTO sessions VALUES('s3','d2','2026-12-21T18:06:00Z','2026-12-21T18:11:00Z');
      INSERT INTO quick_sessions VALUES('s3','d2',1,'toGo');
      INSERT INTO orders VALUES('o3','s3',4,'paid','2026-12-21T18:06:00Z');
      INSERT INTO items VALUES('i3','o3','C12');
      INSERT INTO pickups(order_id,source,name,tail,due,zone,queued)
        VALUES('o3','counter','Demo Lin','0138','2026-12-21T18:30:00Z','America/New_York','2026-12-21T18:08:00Z');
      INSERT INTO portions SELECT 'p3','i3',
        json_set(snapshot,'$.taxBps',825,'$.tax',99,'$.discount',95,'$.total',1299,
          '$.deal',json('{"mode":"fixed","value":95}'),'$.whole',json('false')),
        1299,99,NULL,'sent',original_offer,NULL FROM portions WHERE id='p2';
      INSERT INTO checks VALUES('check3','o3',1299,'paid');
      INSERT INTO payments VALUES('pay3','check3','cash',1500,1299,201,'2026-12-21T18:11:00Z');
      UPDATE orders SET status='sent',version=7 WHERE id='o2';
      UPDATE portions SET held_at='2026-12-21T18:03:00Z',seat_no=1 WHERE id='p2';
      INSERT INTO portions SELECT 'sent','i2',snapshot,total,tax,2,'sent',original_offer,NULL FROM portions WHERE id='p2';
      INSERT INTO portions SELECT 'voided','i2',snapshot,total,tax,3,'cancelled',original_offer,NULL FROM portions WHERE id='p2';
      INSERT INTO checks VALUES('check2','o2',1295,'open');
      INSERT INTO kitchen_batches VALUES('send2','o2',1,'2026-12-21T18:05:00Z'),('send3','o3',1,'2026-12-21T18:08:00Z');
      INSERT INTO tasks SELECT 'task-'||p.id,b.order_id,p.id,b.command_id,b.created,'pending',p.snapshot,p.seat_no
        FROM portions p JOIN items i ON i.id=p.item_id JOIN kitchen_batches b ON b.order_id=i.order_id
        WHERE p.id IN ('sent','voided','p3');
      INSERT INTO stock_debits SELECT portion_id,0,'general-tso',1,command_id FROM tasks WHERE order_id IN ('o2','o3');
      INSERT INTO kitchen_tickets SELECT 'void','task-voided','void','2026-12-21T18:09:00Z','test','Demo Chen',seat_no,snapshot,NULL FROM portions WHERE id='voided';
    `)
    await db.transaction().execute(async (tx) => {
      const row = await tx.selectFrom('pickups').select('order_id').executeTakeFirstOrThrow()
      await saveContact(tx, row.order_id, undefined, '2125550138')
    })
    sqlite.prepare('INSERT INTO commands VALUES(?,?,?)').run(
      legacyCash.commandId,
      createHash('sha256')
        .update(JSON.stringify(legacyCash, Object.keys(legacyCash).sort()))
        .digest('hex'),
      JSON.stringify(cashReceipt),
    )
    if (upgradeTo) {
      const upgrade = await migrator.migrateTo('013_floor')
      if (upgrade.error) throw upgrade.error
      sqlite.exec(
        "UPDATE dining_sessions SET server='Demo Wu',version=3,guests=5,present=3 WHERE session_id='s2'",
      )
      if (upgradeTo !== '013_floor') {
        const next = await migrator.migrateTo(upgradeTo)
        if (next.error) throw next.error
      }
    }
  } finally {
    await db.destroy()
  }
}

function capture(sqlite: Database.Database) {
  const rows = (query: string) => sqlite.prepare(query).all()
  const tables = [
    'days',
    'day_context',
    'orders',
    'portions',
    'tasks',
    'kitchen_tickets',
    'stock_pools',
    'stock_debits',
    'commands',
    'pickups',
    'contact_store',
    'contacts',
    'audit',
  ]
  return [
    ...tables.map((t) => rows('SELECT * FROM ' + t + ' ORDER BY rowid')),
    rows('SELECT id, order_id, due, status FROM checks ORDER BY id'),
    rows('SELECT id,check_id,method,tendered,paid,change,at FROM payments ORDER BY id'),
    rows('SELECT session_id,table_id,released FROM assignments ORDER BY session_id'),
  ]
}

it('017 rolls back registration on 016 and preserves the split, receipts and active held portion', async () => {
  const original = {
    id: 'prior',
    version: 1,
    orderIds: ['o2'],
    confirmed: true,
    unassigned: [],
    bills: [
      {
        id: 'bill1',
        number: 1,
        name: 'Family',
        portionIds: ['sent'],
        sourceCheckIds: ['check2'],
        subtotal: 1295,
        discount: 0,
        tax: 0,
        total: 1295,
      },
    ],
  }
  const baseline = await useFixture(async (path) => {
    await make011(path, '016_splits')
    const db = new Database(path)
    try {
      db.exec(
        "INSERT INTO split_bills(id) VALUES('bill1'); INSERT INTO commands VALUES('save','fixture','{}')",
      )
      db.prepare("INSERT INTO split_plans VALUES('prior',1,'save',0,?)").run(JSON.stringify(original))
      db.exec("UPDATE split_orders SET plan_id='prior',version=1 WHERE order_id='o2'")
      const schema = () => db.prepare('SELECT type,name,sql FROM sqlite_schema ORDER BY name').all()
      const before = schema(),
        data = capture(db)
      db.exec(
        "CREATE TRIGGER fault BEFORE INSERT ON kysely_migration WHEN NEW.name='017_settlements' BEGIN SELECT RAISE(ABORT,'fault'); END",
      )
      await expect(initialize(path)).rejects.toThrow()
      db.exec('DROP TRIGGER fault')
      expect(db.prepare('SELECT max(name) FROM kysely_migration').pluck().get()).toBe('016_splits')
      expect(schema()).toEqual(before)
      expect(capture(db)).toEqual(data)
      return data
    } finally {
      db.close()
    }
  })
  const first = await state()
  expect(first.splits).toMatchObject([original])
  expect(first.splits![0]!.quote).toEqual(expect.any(String))
  expect(first.settlements).toEqual([])
  expect(first.orders.find((o) => o.id === 'o2')).toMatchObject({ unsentCount: 1, check: { due: 1295 } })
  await restart()
  expect(await ok(legacyCash)).toEqual(cashReceipt)
  expect(await ok(oldSend)).toEqual(oldReceipt)
  expect(await state()).toEqual(first)
  const db = new Database(file, { readonly: true })
  try {
    expect(capture(db)).toEqual(baseline)
  } finally {
    db.close()
  }
})

it('016 rolls back a failed upgrade of active grouped checks and preserves the original cash and hold', async () => {
  const baseline = await useFixture(async (path) => {
    await make011(path, '015_groups')
    const db = new Database(path)
    try {
      db.exec(`
        INSERT INTO tables VALUES('A05',4);
        INSERT INTO sessions VALUES('s4','d2','2026-12-21T18:13:00Z',NULL);
        INSERT INTO orders VALUES('o4','s4',2,'draft','2026-12-21T18:13:00Z');
        INSERT INTO assignments(session_id,table_id,assigned) VALUES('s4','A05','2026-12-21T18:13:00Z');
        INSERT INTO dining_sessions VALUES('s4',2,2,2,'Demo Wu',NULL);
        INSERT INTO service_origins VALUES('s4','Demo Lin');
        INSERT INTO dining_groups VALUES('g1','d2','2026-12-21T18:14:00Z',NULL);
        INSERT INTO group_members VALUES('g1','s2','A03','A03','Demo Wu',0,NULL),('g1','s4','A05','A05','Demo Lin',1,NULL);
        CREATE TRIGGER fault BEFORE INSERT ON kysely_migration WHEN NEW.name='016_splits' BEGIN SELECT RAISE(ABORT,'fault'); END;
      `)
      const before = capture(db)
      await expect(initialize(path)).rejects.toThrow()
      expect(db.prepare('SELECT max(name) FROM kysely_migration').pluck().get()).toBe('015_groups')
      expect(db.prepare("SELECT name FROM sqlite_schema WHERE name LIKE 'split_%'").all()).toEqual([])
      expect(capture(db)).toEqual(before)
      db.exec('DROP TRIGGER fault')
      return before
    } finally {
      db.close()
    }
  })
  const first = await state()
  expect(first.splitMode).toBe('table')
  expect(first.splits).toEqual([])
  expect(first.groups).toMatchObject([{ id: 'g1', guests: 7, present: 5, due: 1295 }])
  expect(first.orders.find((o) => o.id === 'o2')).toMatchObject({
    unsentCount: 1,
    check: { id: 'check2', due: 1295 },
  })
  await restart()
  expect(await ok(legacyCash)).toEqual(cashReceipt)
  expect(await ok(oldSend)).toEqual(oldReceipt)
  expect(await state()).toEqual(first)
  const db = new Database(file, { readonly: true })
  try {
    expect(db.prepare('SELECT order_id,mode,plan_id,version FROM split_orders').all()).toEqual([
      { order_id: 'o2', mode: 'table', plan_id: null, version: null },
    ])
    expect(capture(db)).toEqual(baseline)
  } finally {
    db.close()
  }
})

it('015 restores 014 on registration failure and upgrades single-table history without grouping it', async () => {
  const baseline = await useFixture(async (path) => {
    await make011(path, '014_service')
    const db = new Database(path)
    try {
      const before = capture(db)
      const schema = () => db.prepare('SELECT type,name,sql FROM sqlite_schema ORDER BY name').all()
      const original = schema()
      db.exec(
        "CREATE TRIGGER fault BEFORE INSERT ON kysely_migration WHEN NEW.name='015_groups' BEGIN SELECT RAISE(ABORT,'fault'); END",
      )
      await expect(initialize(path)).rejects.toThrow()
      db.exec('DROP TRIGGER fault')
      expect(db.prepare('SELECT max(name) FROM kysely_migration').pluck().get()).toBe('014_service')
      expect(schema()).toEqual(original)
      expect(capture(db)).toEqual(before)
      return before
    } finally {
      db.close()
    }
  })
  const first = await state()
  expect(first.groups).toEqual([])
  expect(first.vacancies).toEqual([])
  expect(first.dining!.sessions).toMatchObject([
    {
      sessionId: 's2',
      orderVersion: 7,
      server: 'Demo Wu',
      tableId: 'A03',
      sourceTableId: 'A03',
      groupId: null,
      guests: 5,
      present: 3,
    },
  ])
  expect(first.orders.find((o) => o.id === 'o2')).toMatchObject({ check: { due: 1295 }, unsentCount: 1 })
  await restart()
  expect(await ok(legacyCash)).toEqual(cashReceipt)
  expect(await ok(oldSend)).toEqual(oldReceipt)
  expect(await state()).toEqual(first)
  const db = new Database(file, { readonly: true })
  try {
    expect(db.prepare('SELECT name FROM kysely_migration WHERE name=?').get('015_groups')).toBeDefined()
    expect(capture(db)).toEqual(baseline)
  } finally {
    db.close()
  }
})

it('014 rolls back registration on a populated 013 and preserves only known service history', async () => {
  const baseline = await useFixture(async (path) => {
    await make011(path, '013_floor')
    const db = new Database(path)
    try {
      const before = capture(db)
      db.exec(
        "CREATE TRIGGER fault BEFORE INSERT ON kysely_migration WHEN NEW.name='014_service' BEGIN SELECT RAISE(ABORT,'fault'); END",
      )
      await expect(initialize(path)).rejects.toThrow()
      expect(db.prepare('SELECT max(name) FROM kysely_migration').pluck().get()).toBe('013_floor')
      expect(
        db
          .prepare("SELECT name FROM sqlite_schema WHERE name LIKE 'service_%' OR name LIKE '%_service'")
          .all(),
      ).toEqual([])
      expect(capture(db)).toEqual(before)
      db.exec('DROP TRIGGER fault')
      return before
    } finally {
      db.close()
    }
  })
  const first = await state()
  expect(first.dining!.sessions).toMatchObject([
    {
      sessionId: 's2',
      version: 3,
      guests: 5,
      present: 3,
      server: 'Demo Wu',
      originalServer: 'Demo Wu',
      orderVersion: 7,
    },
  ])
  expect(first.orders.find((o) => o.id === 'o1')?.payment).toMatchObject({
    tableId: 'A03',
    collectedBy: null,
  })
  expect(first.orders.find((o) => o.id === 'o3')?.payment).toMatchObject({
    tableId: null,
    collectedBy: null,
  })
  const active = first.orders.find((o) => o.id === 'o2')!
  expect(active.portions.length).toBeGreaterThan(0)
  for (const p of active.portions)
    expect(p).toMatchObject({ originTableId: 'A03', creditedTo: 'Demo Wu', enteredBy: null })
  expect(first.tickets).toMatchObject([{ tableId: 'A03' }])
  for (const t of first.tasks) expect(t.tableId).toBe(t.orderId === 'o3' ? null : 'A03')
  await restart()
  expect(await ok(legacyCash)).toEqual(cashReceipt)
  expect(await ok(oldSend)).toEqual(oldReceipt)
  expect(await state()).toEqual(first)
  const db = new Database(file, { readonly: true })
  try {
    expect(capture(db)).toEqual(baseline)
  } finally {
    db.close()
  }
})

it(
  'F05 rolls back 012 registration, restores the 011 backup, replays receipts and finishes service',
  { timeout: 15000 },
  async () => {
    const before = await useFixture(async (path) => {
      const backup = path + '.backup'
      await make011(backup)
      const restore = () => {
        copyFileSync(backup, path)
        copyFileSync(backup + '.contact-key', path + '.contact-key')
      }
      restore()
      const sqlite = new Database(path)
      let baseline
      try {
        baseline = capture(sqlite)
        sqlite.exec(
          "CREATE TRIGGER fault BEFORE INSERT ON kysely_migration WHEN NEW.name='012_foundation' BEGIN SELECT RAISE(ABORT,'fault'); END",
        )
        await expect(initialize(path)).rejects.toThrow()
        expect(capture(sqlite)).toEqual(baseline)
        expect(sqlite.prepare('SELECT max(name) FROM kysely_migration').pluck().get()).toBe(
          '011_quality',
        )
        expect(
          sqlite
            .prepare(
              "SELECT name FROM sqlite_schema WHERE name IN ('check_allocations','payment_allocations')",
            )
            .all(),
        ).toEqual([])
      } finally {
        sqlite.close()
      }
      restore()
      return baseline
    })
    const first = await state()
    expect(first.capabilities?.contacts).toBe(true)
    expect(first.days.find((day) => day.id === 'd1')?.report).toEqual(oldReport)
    expect(first.orders.find((order) => order.id === 'o3')).toMatchObject({
      status: 'paid',
      check: {
        version: 1,
        due: 1299,
        allocations: [{ portionId: 'p3', subtotal: 1295, discount: 95, tax: 99, total: 1299 }],
      },
      payment: { paid: 1299, allocations: [{ checkId: 'check3', amount: 1299 }] },
      collection: { collected: null, contact: true },
    })
    expect(first.orders.find((order) => order.id === 'o2')).toMatchObject({
      tableId: 'A03',
      check: { version: 1, due: 1295, allocations: [{ portionId: 'sent' }] },
      unsentCount: 1,
    })
    await restart()
    expect(await ok(oldSend)).toEqual(oldReceipt)
    expect(await ok(legacyCash)).toEqual(cashReceipt)
    expect(await state()).toEqual(first)
    const sqlite = new Database(file, { readonly: true })
    try {
      expect(capture(sqlite)).toEqual(before)
      expect(
        sqlite
          .prepare(
            'SELECT check_id,portion_id,subtotal,discount,tax,total FROM check_allocations ORDER BY check_id',
          )
          .raw()
          .all(),
      ).toEqual([
        ['check1', 'p1', 1295, 0, 0, 1295],
        ['check2', 'sent', 1295, 0, 0, 1295],
        ['check3', 'p3', 1295, 95, 99, 1299],
      ])
      expect(
        sqlite
          .prepare('SELECT payment_id,check_id,amount FROM payment_allocations ORDER BY payment_id')
          .raw()
          .all(),
      ).toEqual([
        ['pay1', 'check1', 1295],
        ['pay3', 'check3', 1299],
      ])
      expect(sqlite.pragma('integrity_check', { simple: true })).toBe('ok')
      expect(sqlite.pragma('foreign_key_check')).toEqual([])
    } finally {
      sqlite.close()
    }
    const found = await app.inject({
      method: 'POST',
      url: '/api/contact',
      payload: { terminal: 'POS-01', action: 'search', phone: '2125550138' },
    })
    expect(found.json()).toEqual({ ids: ['o3'] })
    await fail({ ...legacyCash, tendered: 2000 }, 'COMMAND_MISMATCH')
    await autoClear()
    const ref = { dayId: 'd2', orderId: 'o2' }
    const fire = { ...base(), ...ref, version: 7, kind: 'firePortion' as const, portionId: 'p2' }
    const fired = await ok(fire)
    expect(await ok(fire)).toEqual(fired)
    const paid = await ok({
      ...base(),
      ...ref,
      version: 8,
      kind: 'cash',
      checkId: 'check2',
      tendered: 3000,
    })
    expect(paid).toMatchObject({
      change: 410,
      checkVersion: 3,
      settlements: [{ checkId: 'check2', amount: 2590 }],
    })
    await ok({ ...close('d2'), carry: ['o3'] })
    const pickupRef = { dayId: 'd2', orderId: 'o3', kind: 'pickup' as const }
    await ok({ ...base(), ...pickupRef, version: 4, step: 'ready' })
    const collect = { ...base(), ...pickupRef, version: 5, step: 'collect' as const }
    const receipt = await ok(collect)
    await restart()
    expect(await ok(collect)).toEqual(receipt)
    const last = await state()
    expect(last.days.find((day) => day.id === 'd1')?.report).toEqual(oldReport)
    expect(last.days.find((day) => day.id === 'd2')?.report).toMatchObject({
      net: 3889,
      tax: 99,
      discount: 95,
      orders: 2,
    })
    expect(last.tasks).toHaveLength(first.tasks.length + 1)
    expect(last.orders.find((order) => order.id === 'o2')).toMatchObject({
      check: { status: 'paid', version: 3, due: 2590 },
      payment: { paid: 2590, allocations: [{ checkId: 'check2', amount: 2590 }] },
    })
  },
)

it.each([
  [
    'check totals that cancel out',
    "UPDATE checks SET due=due+CASE id WHEN 'check2' THEN 1 ELSE -1 END WHERE id IN ('check2','check3')",
  ],
  ['payment amount', "UPDATE payments SET paid=paid+1,change=change-1 WHERE id='pay3'"],
  ['frozen tax', "UPDATE portions SET snapshot=json_set(snapshot,'$.tax',98) WHERE id='p3'"],
])('F05 rejects inconsistent 011 %s without changing the legacy database', async (_, mutate) => {
  const path = file + '.unbalanced'
  await make011(path)
  const sqlite = new Database(path)
  try {
    sqlite.exec(mutate)
    const before = capture(sqlite)
    await expect(initialize(path)).rejects.toThrow()
    expect(capture(sqlite)).toEqual(before)
    expect(sqlite.prepare('SELECT max(name) FROM kysely_migration').pluck().get()).toBe('011_quality')
  } finally {
    sqlite.close()
  }
})
