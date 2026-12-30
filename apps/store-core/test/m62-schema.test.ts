import { it, expect } from 'vitest'
import Database from 'better-sqlite3'
import { fixture } from './upgrade-fixture.ts'
import { initialize } from '../src/platform/database.ts'
it('B04 registration failure leaves no partial dispatch tables or duplicate work after retry', async () => {
  const { path } = await fixture(true)
  const sql = new Database(path)
  try {
    sql.exec(
      "CREATE TRIGGER block_dispatch BEFORE INSERT ON kysely_migration WHEN NEW.name='020_dispatch' BEGIN SELECT RAISE(ABORT,'dispatch fault'); END",
    )
    await expect(initialize(path, true).then((db) => db.destroy())).rejects.toThrow('dispatch fault')
    expect(sql.prepare("SELECT name FROM sqlite_master WHERE name='kitchen_work'").get()).toBeUndefined()
    sql.exec('DROP TRIGGER block_dispatch')
    for (let i = 0; i < 2; i++) {
      await (await initialize(path, true)).destroy()
      expect(sql.prepare('SELECT count(*) FROM kitchen_jobs').pluck().get()).toBe(0)
      expect(sql.pragma('foreign_key_check')).toEqual([])
    }
  } finally {
    sql.close()
  }
})
