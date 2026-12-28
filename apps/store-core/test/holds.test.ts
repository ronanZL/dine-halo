import { it, expect } from 'vitest'
import Database from 'better-sqlite3'
import { Kysely, SqliteDialect } from 'kysely'
import { Migrator } from 'kysely/migration'
import * as local from '../src/platform/migrations/001-local.ts'
import * as portions from '../src/platform/migrations/002-portions.ts'
import * as batches from '../src/platform/migrations/003-batches.ts'
import * as adjustments from '../src/platform/migrations/004-adjustments.ts'
import { createServer } from '../src/server.ts'
import { makeM1, oldSend, oldReceipt } from './m1-fixture.ts'
import {
  add,
  base,
  fail,
  file,
  ok,
  post,
  restart,
  seat,
  send,
  sql,
  start,
  state,
  useFixture,
  type Ref,
} from './harness.ts'

const action = (
  ref: Ref,
  version: number,
  portionId: string,
  kind: 'holdPortion' | 'resumePortion' | 'firePortion',
) => ({
  ...base(),
  ...ref,
  version,
  portionId,
  kind,
})

it('H1: keeps held time across edits and restart, rejects a mixed batch and blocks cash', async () => {
  const r = await start()
  const a = (await ok(add(r))).portionId!
  const b = (await ok(add({ ...r, version: 2 }))).portionId!
  const hold = action(r, 3, b, 'holdPortion')
  const receipt = await ok(hold)
  const heldAt = (await state()).orders[0]!.portions[1]!.heldAt
  expect(heldAt).toEqual(expect.any(String))
  await fail(send({ ...r, version: 3 }, a, b), 'VERSION_CONFLICT')
  await fail(send({ ...r, version: 4 }, a, b), 'PORTION_HELD')
  await fail(action(r, 4, b, 'holdPortion'), 'INVALID_STATE')
  await ok({
    ...base(),
    ...r,
    version: 4,
    kind: 'editPortion',
    portionId: b,
    seatNo: 2,
    choices: ['hot', 'fried'],
  })
  const first = await ok(send({ ...r, version: 5 }, a))
  await restart()
  expect(await ok(hold)).toEqual(receipt)
  const s = await state()
  expect(s.orders[0]).toMatchObject({
    total: 2740,
    unsentCount: 1,
    version: 6,
    check: { due: 1295 },
    portions: [{ heldAt: null }, { heldAt, seatNo: 2, total: 1445, status: 'unsent' }],
  })
  expect(s.tasks).toHaveLength(1)
  expect(s.stock.find((x) => x.code === 'D12')?.remaining).toBe(19)
  await fail(
    { ...base(), ...r, version: 6, kind: 'cash', checkId: first.checkId!, tendered: 3000 },
    'UNSENT',
  )
  const resume = { ...action(r, 6, b, 'resumePortion'), terminal: 'POS-02' }
  const resumed = await ok(resume)
  expect((await state()).tasks).toEqual(s.tasks)
  expect((await state()).orders[0]?.portions[1]?.heldAt).toBeNull()
  await fail(action(r, 7, b, 'firePortion'), 'INVALID_STATE')
  await ok(send({ ...r, version: 7 }, b))
  expect(await ok(resume)).toEqual(resumed)
  expect((await state()).tasks[1]).toMatchObject({
    batchNo: 2,
    portionId: b,
    seatNo: 2,
    snapshot: { total: 1445 },
  })
})
it('H2: only the owning open order can hold an unsent portion, and cancellation clears the hold', async () => {
  const r = await start()
  const id = (await ok(add(r))).portionId!
  const other = { ...r, orderId: (await ok({ ...seat(r.dayId), tableId: 'A01' })).entityId }
  await fail(action(other, 1, id, 'holdPortion'), 'NOT_FOUND')
  await fail(action(r, 2, id, 'resumePortion'), 'INVALID_STATE')
  await ok(action(r, 2, id, 'holdPortion'))
  await fail(action(other, 1, id, 'firePortion'), 'NOT_FOUND')
  await fail(action(other, 1, id, 'resumePortion'), 'NOT_FOUND')
  await ok({ ...r, ...base(), version: 3, kind: 'cancelPortion', portionId: id })
  for (const kind of ['resumePortion', 'holdPortion', 'firePortion'] as const)
    await fail(action(r, 4, id, kind), 'INVALID_STATE')
  expect((await state()).orders.find((o) => o.id === r.orderId)).toMatchObject({
    total: 0,
    unsentCount: 0,
    portions: [{ status: 'cancelled', heldAt: null }],
  })
  expect((await state()).tasks).toEqual([])
  const otherId = (await ok(add(other))).portionId!
  await ok(send({ ...other, version: 2 }, otherId))
  await fail(action(other, 3, otherId, 'holdPortion'), 'INVALID_STATE')
})
it('H3: fires only one held portion once, including competing terminals and receipt replay', async () => {
  const r = await start()
  const a = (await ok(add(r))).portionId!
  const b = (await ok(add({ ...r, version: 2 }))).portionId!
  await ok(action(r, 3, a, 'holdPortion'))
  await ok(action(r, 4, b, 'holdPortion'))
  const cmd = action(r, 5, b, 'firePortion')
  const peer = { ...cmd, ...base(), terminal: 'POS-02' }
  const results = await Promise.all([post(cmd), post(peer)])
  expect(results.filter((x) => x.ok)).toHaveLength(1)
  expect(results.find((x) => !x.ok)).toMatchObject({ error: { code: 'VERSION_CONFLICT' } })
  const winner = results[0].ok ? cmd : peer
  await restart()
  expect(await post(winner)).toEqual(results.find((x) => x.ok))
  await fail({ ...winner, portionId: a }, 'COMMAND_MISMATCH')
  const s = await state()
  expect(s.orders[0]).toMatchObject({
    version: 6,
    check: { due: 1295 },
    portions: [{ heldAt: expect.any(String) }, { heldAt: null, status: 'sent' }],
  })
  expect(s.tasks).toMatchObject([{ batchNo: 1, portionId: b, commandId: winner.commandId }])
  expect(s.stock.find((x) => x.code === 'C12')?.remaining).toBe(19)
  const audit = s.audit.filter((e) => e.kind === 'firePortion' && e.outcome === 'success')
  expect(audit).toHaveLength(1)
  expect(JSON.parse(audit[0]!.detail)).toMatchObject({ portionIds: [b], batchNo: 1 })
  expect((await ok(action(r, 6, a, 'firePortion'))).batchNo).toBe(2)
  expect((await state()).orders[0]?.check?.due).toBe(2590)
})
it('H4: shortage and a late receipt failure preserve the hold and roll back the whole batch', async () => {
  const r = await start()
  const id = (await ok(add(r))).portionId!
  await ok(action(r, 2, id, 'holdPortion'))
  sql("UPDATE stock_pools SET remaining=0 WHERE id='general-tso'")
  await fail(action(r, 3, id, 'firePortion'), 'STOCK_SHORTAGE')
  sql("UPDATE stock_pools SET remaining=1 WHERE id='general-tso'")
  const before = await state()
  expect(before.orders[0]?.portions[0]?.heldAt).toEqual(expect.any(String))
  const fire = action(r, 3, id, 'firePortion')
  sql("CREATE TRIGGER fault BEFORE UPDATE ON commands BEGIN SELECT RAISE(ABORT,'lost'); END")
  await fail(fire, 'INTERNAL')
  await restart()
  const after = await state()
  expect(after.orders).toEqual(before.orders)
  expect(after.tasks).toEqual([])
  expect(after.stock).toEqual(before.stock)
  expect(after.audit[0]).toMatchObject({ commandId: fire.commandId, outcome: 'failure' })
  sql('DROP TRIGGER fault')
  expect(await ok(fire)).toMatchObject({ batchNo: 1, version: 4, portionIds: [id] })
})
it('H5: rolls back failed 005 registration on a 004 database and preserves older orders', async () => {
  const before = await useFixture(async (path) => {
    await makeM1(path, 'same')
    const legacy = new Kysely<unknown>({ dialect: new SqliteDialect({ database: new Database(path) }) })
    try {
      const { error } = await new Migrator({
        db: legacy,
        disableTransactions: true,
        provider: {
          async getMigrations() {
            return {
              '001_local': local,
              '002_portions': portions,
              '003_batches': batches,
              '004_adjustments': adjustments,
            }
          },
        },
      }).migrateToLatest()
      if (error) throw error
    } finally {
      await legacy.destroy()
    }
    const probe = new Database(path)
    try {
      const snapshot = probe.prepare('SELECT id,snapshot FROM portions ORDER BY id').all()
      probe.exec(
        "CREATE TRIGGER fault BEFORE INSERT ON kysely_migration WHEN NEW.name='005_holds' BEGIN SELECT RAISE(ABORT,'fault'); END",
      )
      await expect(createServer({ dbPath: path })).rejects.toThrow()
      expect(
        probe.prepare("SELECT name FROM pragma_table_info('portions') WHERE name='held_at'").get(),
      ).toBeUndefined()
      expect(probe.prepare('SELECT id,snapshot FROM portions ORDER BY id').all()).toEqual(snapshot)
      probe.exec('DROP TRIGGER fault')
      return snapshot
    } finally {
      probe.close()
    }
  })
  const db = new Database(file, { readonly: true })
  try {
    expect(db.prepare('SELECT id,snapshot FROM portions ORDER BY id').all()).toEqual(before)
    expect(db.pragma('foreign_key_check')).toEqual([])
  } finally {
    db.close()
  }
  expect(await ok(oldSend)).toEqual(oldReceipt)
  const s = await state()
  expect(s.orders.every((o) => o.portions.every((p) => p.heldAt === null))).toBe(true)
  expect(s.orders.find((o) => o.id === 'o1')?.payment?.paid).toBe(1295)
  await ok(action({ dayId: 'd2', orderId: 'o2', version: 2 }, 2, 'p2', 'holdPortion'))
})
