import { it, expect } from 'vitest'
import Database from 'better-sqlite3'
import { Kysely, SqliteDialect } from 'kysely'
import { Migrator } from 'kysely/migration'
import * as local from '../src/platform/migrations/001-local.ts'
import * as portions from '../src/platform/migrations/002-portions.ts'
import * as batches from '../src/platform/migrations/003-batches.ts'
import * as adjustments from '../src/platform/migrations/004-adjustments.ts'
import * as holds from '../src/platform/migrations/005-holds.ts'
import { makeM1, oldSend, oldReceipt } from './m1-fixture.ts'
import { initialize } from '../src/platform/database.ts'
import { useFixture, file, ok, restart, state } from './harness.ts'
function capture(db: Database.Database) {
  const tables = [
    'orders',
    'portions',
    'days',
    'commands',
    'payments',
    'tasks',
    'kitchen_tickets',
    'menu',
  ]
  return [
    ...tables.map((t) => db.prepare('SELECT * FROM ' + t + ' ORDER BY rowid').all()),
    db.prepare('SELECT id,order_id,due,status FROM checks ORDER BY rowid').all(),
    db.prepare('SELECT id,remaining FROM stock_pools').all(),
    db.prepare('SELECT portion_id,pool_id,command_id FROM stock_debits').all(),
    db.prepare('SELECT portion_id,command_id,quantity,reason,approved_by FROM stock_returns').all(),
  ]
}
it('A01 registration rollback on a populated 005, forward retry and restart', async () => {
  const before = await useFixture(async (path) => {
    await makeM1(path, 'same')
    const sqlite = new Database(path)
    const db = new Kysely<unknown>({ dialect: new SqliteDialect({ database: sqlite }) })
    try {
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
            }
          },
        },
      }).migrateToLatest()
      if (error) throw error
      sqlite.exec(`
 INSERT INTO stock_pools VALUES('general-tso',19);
 INSERT INTO stock_links VALUES('C12','general-tso');
 INSERT INTO commands VALUES('batch','fixture','{}'),('void','fixture','{}');
 INSERT INTO kitchen_batches VALUES('batch','o2',1,'2026-12-21T18:10:00Z');
 UPDATE orders SET status='sent',version=7 WHERE id='o2';
 INSERT INTO checks VALUES('check2','o2',1295,'open');
 INSERT INTO portions SELECT 'held',item_id,json_set(snapshot,'$.extra',150,'$.total',1445,'$.subtotal',1445,'$.choices[1].id','fried','$.choices[1].extra',150),1445,0,1,'unsent',original_offer,'2026-12-21T18:03:00Z' FROM portions WHERE id='p2';
 INSERT INTO portions SELECT 'returned',item_id,snapshot,total,tax,2,'cancelled',original_offer,NULL FROM portions WHERE id='p2';
 INSERT INTO portions SELECT 'sent',item_id,snapshot,total,tax,3,'sent',original_offer,NULL FROM portions WHERE id='p2';
 INSERT INTO tasks SELECT 'task-'||id,'o2',id,'batch','2026-12-21T18:10:00Z','pending',snapshot,seat_no FROM portions WHERE id IN ('returned','sent');
 INSERT INTO stock_debits VALUES('sent','general-tso','batch'),('returned','general-tso','batch');
 INSERT INTO kitchen_tickets SELECT 'void','task-returned','void','2026-12-21T18:11:00Z','test','Demo Chen',2,snapshot,NULL FROM portions WHERE id='returned';
 INSERT INTO stock_returns VALUES('returned','void',1,'test','Demo Chen');
 CREATE TRIGGER fault BEFORE INSERT ON kysely_migration WHEN NEW.name='006_menu' BEGIN SELECT RAISE(ABORT,'fault'); END;
 `)
      const old = capture(sqlite)
      await expect(initialize(path)).rejects.toThrow()
      expect(capture(sqlite)).toEqual(old)
      expect(
        sqlite
          .prepare(
            "SELECT name FROM sqlite_master WHERE name IN ('controls','menu_versions','old_returns')",
          )
          .all(),
      ).toEqual([])
      expect(sqlite.prepare('SELECT max(name) FROM kysely_migration').pluck().get()).toBe('005_holds')
      sqlite.exec('DROP TRIGGER fault')
      return old
    } finally {
      await db.destroy()
    }
  })
  const first = await state()
  await restart()
  expect(await state()).toEqual(first)
  expect(await ok(oldSend)).toEqual(oldReceipt)
  const db = new Database(file, { readonly: true })
  try {
    expect(capture(db)).toEqual(before)
    expect(db.pragma('integrity_check', { simple: true })).toBe('ok')
    expect(db.pragma('foreign_key_check')).toEqual([])
  } finally {
    db.close()
  }
})
