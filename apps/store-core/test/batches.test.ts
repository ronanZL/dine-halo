import { it, expect } from 'vitest'
import Database from 'better-sqlite3'
import { Kysely, SqliteDialect } from 'kysely'
import { Migrator } from 'kysely/migration'
import * as local from '../src/platform/migrations/001-local.ts'
import * as batches from '../src/platform/migrations/003-batches.ts'
import * as portions from '../src/platform/migrations/002-portions.ts'
import { makeM1, oldReceipt, oldSend } from './m1-fixture.ts'
import { createServer } from '../src/server.ts'
import type { Command, State, Result } from '@dinehalo/contracts'
import {
  autoClear,
  file,
  start,
  base,
  state,
  ok,
  post,
  fail,
  add,
  seat,
  close,
  send,
  sql,
  restart,
  type Ref,
} from './harness.ts'

const tea = (ref: Ref) => ({ ...add(ref, []), code: 'T01' })
const pay = (ref: Ref, checkId: string) => ({
  ...ref,
  ...base(),
  kind: 'cash' as const,
  checkId,
  tendered: 3000,
})
const last = () => sql("UPDATE stock_pools SET remaining=1 WHERE id='general-tso'")
const remaining = async (code: string) => (await state()).stock.find((s) => s.code === code)!.remaining
function debits() {
  const db = new Database(file, { readonly: true })
  try {
    return db.prepare('SELECT portion_id,pool_id,command_id FROM stock_debits ORDER BY rowid').all()
  } finally {
    db.close()
  }
}

it('2,6: bills only sent portions, replays batch two after restart, settles and closes once', async () => {
  await autoClear()
  const r = await start()
  const a = (await ok({ ...add(r), seatNo: 1 })).portionId!
  const b = (await ok({ ...add({ ...r, version: 2 }, ['hot', 'fried']), seatNo: 2 })).portionId!
  const first = await ok(send({ ...r, version: 3 }, a, b))
  expect(first.batchNo).toBe(1)
  expect(await remaining('C12')).toBe(18)
  const c = (await ok(tea({ ...r, version: 4 }))).portionId!
  expect((await state()).orders[0]).toMatchObject({
    total: 2990,
    check: { id: first.checkId, due: 2740 },
    unsentCount: 1,
  })
  await fail(pay({ ...r, version: 5 }, first.checkId!), 'UNSENT')
  const second = send({ ...r, version: 5 }, c)
  const receipt = await ok(second)
  expect(receipt).toMatchObject({ batchNo: 2, version: 6, checkId: first.checkId, portionIds: [c] })
  await restart()
  expect(await ok(second)).toEqual(receipt)
  await fail({ ...second, portionIds: [a] }, 'COMMAND_MISMATCH')
  await fail(send({ ...r, version: 6 }, c), 'INVALID_STATE')
  const s = await state()
  expect(s.tasks).toMatchObject([
    { portionId: a, batchNo: 1, seatNo: 1 },
    { portionId: b, batchNo: 1, seatNo: 2 },
    { portionId: c, batchNo: 2, seatNo: null },
  ])
  expect(s.orders[0]).toMatchObject({
    total: 2990,
    check: { id: first.checkId, due: 2990 },
    unsentCount: 0,
  })
  expect(s.audit.filter((e) => e.kind === 'send' && e.outcome === 'success')).toHaveLength(2)
  expect(debits()).toHaveLength(3)
  expect(await remaining('T01')).toBe(19)
  expect((await ok(pay({ ...r, version: 6 }, first.checkId!))).change).toBe(10)
  await ok(close(r.dayId))
  await restart()
  expect(await ok(second)).toEqual(receipt)
  expect((await state()).days[0]?.report).toMatchObject({ orders: 1, net: 2990, due: 2990, change: 10 })
})

it('5: the last shared portion goes to exactly one of two orders', async () => {
  last()
  const a = await start()
  const b = { ...a, orderId: (await ok({ ...seat(a.dayId), tableId: 'A01' })).entityId }
  const p = (await ok(add(a))).portionId!
  const q = (await ok({ ...add(b, []), code: 'D12' })).portionId!
  const results = await Promise.all([
    post(send({ ...a, version: 2 }, p)),
    post({ ...send({ ...b, version: 2 }, q), terminal: 'POS-02' }),
  ])
  expect(results.filter((r) => r.ok)).toHaveLength(1)
  expect(results.find((r) => !r.ok)).toMatchObject({
    error: { code: 'STOCK_SHORTAGE', shortage: { remaining: 0, required: 1 } },
  })
  for (const code of ['C12', 'D12']) expect(await remaining(code)).toBe(0)
  const s = await state()
  expect(s.tasks).toHaveLength(1)
  expect(debits()).toHaveLength(1)
  expect(s.orders.filter((o) => !o.check)).toMatchObject([{ version: 2, unsentCount: 1 }])
  expect(s.audit[0]).toMatchObject({ outcome: 'failure', detail: 'STOCK_SHORTAGE' })
})

it('13: validates the entire selection, aggregates by pool, and allows manual reselection', async () => {
  last()
  const ref = await start()
  const a = (await ok(add(ref))).portionId!
  const b = (await ok({ ...add({ ...ref, version: 2 }, []), code: 'D12' })).portionId!
  const teaId = (await ok(tea({ ...ref, version: 3 }))).portionId!
  const r = { ...ref, version: 4 }
  const before = await state()
  expect(await post(send(r, teaId, a, b))).toMatchObject({
    error: { code: 'STOCK_SHORTAGE', shortage: { remaining: 1, required: 2 } },
  })
  expect((await state()).orders).toEqual(before.orders)
  expect((await state()).stock).toEqual(before.stock)
  expect((await state()).tasks).toEqual([])
  expect(debits()).toEqual([])
  await fail({ ...base(), ...r, kind: 'send' }, 'SELECTION_REQUIRED')
  await fail(send(r), 'EMPTY')
  await fail(send(r, a, a), 'DUPLICATE_PORTION')
  await fail(send(r, a, 'unknown'), 'NOT_FOUND')
  const first = await ok(send(r, a, teaId))
  const partial = { ...r, version: 5 }
  await fail(send(partial, b), 'STOCK_SHORTAGE')
  await fail(send(partial, b, a), 'INVALID_STATE')
  await fail(pay(partial, first.checkId!), 'UNSENT')
  expect((await state()).orders[0]).toMatchObject({ version: 5, unsentCount: 1, check: { due: 1545 } })
  expect(debits()).toHaveLength(2)
  await ok({ ...base(), ...partial, kind: 'cancelPortion', portionId: b })
  await fail(send({ ...r, version: 6 }, b), 'INVALID_STATE')
  expect((await ok(pay({ ...r, version: 6 }, first.checkId!))).change).toBe(1455)
})

it('7: rollback after batch two restores all balances, tasks, order version and check', async () => {
  const ref = await start()
  const a = (await ok(add(ref))).portionId!
  await ok(send({ ...ref, version: 2 }, a))
  const b = (await ok(tea({ ...ref, version: 3 }))).portionId!
  const cmd = send({ ...ref, version: 4 }, b)
  const before = await state()
  sql("CREATE TRIGGER fault BEFORE UPDATE ON commands BEGIN SELECT RAISE(ABORT,'fault'); END")
  await fail(cmd, 'INTERNAL')
  await restart()
  const after = await state()
  expect(after.tasks).toEqual(before.tasks)
  expect(after.orders).toEqual(before.orders)
  expect(after.stock).toEqual(before.stock)
  expect(debits()).toHaveLength(1)
  expect(after.audit.filter((a) => a.commandId === cmd.commandId)).toMatchObject([
    { outcome: 'failure' },
  ])
  sql('DROP TRIGGER fault')
  expect((await ok(cmd)).batchNo).toBe(2)
})

it('rejects foreign portions, protects kitchen snapshots and allows editing the unsent remainder', async () => {
  const ref = await start()
  const other = { ...ref, orderId: (await ok({ ...seat(ref.dayId), tableId: 'A01' })).entityId }
  const a = (await ok(add(ref))).portionId!
  const b = (await ok(add({ ...ref, version: 2 }))).portionId!
  const foreign = (await ok(add(other))).portionId!
  await fail(send({ ...ref, version: 3 }, a, foreign), 'NOT_FOUND')
  await ok(send({ ...ref, version: 3 }, a))
  await ok({
    ...base(),
    ...ref,
    version: 4,
    kind: 'editPortion',
    portionId: b,
    seatNo: 2,
    choices: ['hot', 'fried'],
  })
  await ok(send({ ...ref, version: 5 }, b))
  sql("UPDATE portions SET snapshot=json_set(snapshot,'$.zh','later'),seat_no=3")
  const s = await state()
  expect(s.tasks).toMatchObject([
    { seatNo: null, snapshot: { zh: '左宗鸡午餐套餐', total: 1295 } },
    { seatNo: 2, snapshot: { total: 1445 } },
  ])
  expect(s.orders.find((o) => o.id === ref.orderId)?.check?.due).toBe(2740)
})

it('16: failed 003 registration rolls back to 002, then preserves an open bill and original seat', async () => {
  const dbPath = file + '.previous'
  await makeM1(dbPath, 'same')
  const sqlite = new Database(dbPath)
  const legacy = new Kysely<unknown>({ dialect: new SqliteDialect({ database: sqlite }) })
  try {
    const migrator = new Migrator({
      db: legacy,
      disableTransactions: true,
      provider: {
        async getMigrations() {
          return { '001_local': local, '002_portions': portions }
        },
      },
    })
    const { error } = await migrator.migrateToLatest()
    if (error) throw error
    sqlite.exec(`
      UPDATE portions SET seat_no=2,status='sent' WHERE id='p2';
      UPDATE orders SET status='sent',version=3 WHERE id='o2';
      INSERT INTO commands VALUES ('second','fixture',NULL);
      INSERT INTO checks VALUES('check2','o2',1295,'open');
      INSERT INTO tasks VALUES('task2','o2','p2','second','2026-12-21T18:10:00Z','pending');
      CREATE TRIGGER fault BEFORE INSERT ON kysely_migration BEGIN SELECT RAISE(ABORT,'fault'); END;
    `)
  } finally {
    await legacy.destroy()
  }
  await expect(createServer({ dbPath })).rejects.toThrow()
  const probe = new Database(dbPath)
  try {
    expect(
      probe.prepare("SELECT name FROM sqlite_master WHERE name='kitchen_batches'").get(),
    ).toBeUndefined()
    expect(
      probe.prepare("SELECT name FROM pragma_table_info('tasks') WHERE name='snapshot'").get(),
    ).toBeUndefined()
    probe.exec('DROP TRIGGER fault')
  } finally {
    probe.close()
  }
  const server = await createServer({ dbPath })
  try {
    const run = async (payload: Command) => {
      const result = (
        await server.inject({ method: 'POST', url: '/api/commands', payload })
      ).json<Result>()
      if (!result.ok) throw Error(result.error.code)
      return result.result
    }
    expect(await run(oldSend)).toEqual(oldReceipt)
    const ref = { orderId: 'o2', dayId: 'd2', version: 3 }
    const extra = await run(tea(ref))
    expect(await run(send({ ...ref, version: 4 }, extra.portionId!))).toMatchObject({
      checkId: 'check2',
      batchNo: 2,
    })
    const view = (await server.inject('/api/state')).json<State>()
    expect(view.orders.find((o) => o.id === 'o2')?.check?.due).toBe(1545)
    expect(view.tasks.filter((t) => t.orderId === 'o2')).toMatchObject([
      { id: 'task2', seatNo: 2, batchNo: 1 },
      { batchNo: 2 },
    ])
    expect(view.stock.find((l) => l.code === 'C12')?.remaining).toBe(20)
    expect(view.stock.find((l) => l.code === 'T01')?.remaining).toBe(19)
    const legacyReturn = {
      ...base(),
      ...ref,
      version: 5,
      kind: 'cancelPortion' as const,
      portionId: 'p2',
      reason: '取消',
    }
    const denied = await server.inject({
      method: 'POST',
      url: '/api/commands',
      payload: {
        ...legacyReturn,
        ...base(),
        restock: { unprepared: true, approvedBy: 'Demo Chen', reason: '确认' },
      },
    })
    expect(denied.json()).toMatchObject({ ok: false, error: { code: 'NO_DEBIT' } })
    await run(legacyReturn)
    const updated = (await server.inject('/api/state')).json<State>()
    expect(updated.tickets).toMatchObject([{ taskId: 'task2', kind: 'void', restock: null }])
    expect(updated.orders.find((o) => o.id === 'o2')?.check?.due).toBe(250)
    expect(updated.stock).toEqual(view.stock)
  } finally {
    await server.close()
  }
})

it('serializes competing terminals and identical retries of one selected portion', async () => {
  const r = await start()
  const id = (await ok(add(r))).portionId!
  const cmd = send({ ...r, version: 2 }, id)
  const [a, b, peer] = await Promise.all([
    post(cmd),
    post(cmd),
    post({ ...cmd, ...base(), terminal: 'POS-02' }),
  ])
  expect(a).toEqual(b)
  expect([a, peer].filter((result) => result.ok)).toHaveLength(1)
  expect([a, peer].find((result) => !result.ok)).toMatchObject({ error: { code: 'VERSION_CONFLICT' } })
  expect(await remaining('D12')).toBe(19)
  expect(debits()).toHaveLength(1)
  expect((await state()).tasks).toHaveLength(1)
})

it('004 registration failure restores the old checks and payments with intact foreign keys', async () => {
  const dbPath = file + '.003'
  await makeM1(dbPath, 'same')
  const sqlite = new Database(dbPath)
  const legacy = new Kysely<unknown>({ dialect: new SqliteDialect({ database: sqlite }) })
  try {
    const { error } = await new Migrator({
      db: legacy,
      disableTransactions: true,
      provider: {
        async getMigrations() {
          return { '001_local': local, '002_portions': portions, '003_batches': batches }
        },
      },
    }).migrateToLatest()
    if (error) throw error
    sqlite.exec(`CREATE TRIGGER fault BEFORE INSERT ON kysely_migration WHEN NEW.name='004_adjustments'
 BEGIN SELECT RAISE(ABORT,'fault'); END`)
  } finally {
    await legacy.destroy()
  }
  await expect(createServer({ dbPath })).rejects.toThrow()
  const probe = new Database(dbPath)
  try {
    expect(
      probe
        .prepare(
          "SELECT name FROM sqlite_master WHERE name IN ('kitchen_tickets','stock_returns','prior_payments','prior_checks')",
        )
        .all(),
    ).toEqual([])
    expect(probe.prepare("SELECT sql FROM sqlite_master WHERE name='checks'").get()).not.toMatchObject({
      sql: expect.stringContaining('cancelled'),
    })
    expect(probe.prepare("SELECT paid FROM payments WHERE check_id='check1'").get()).toEqual({
      paid: 1295,
    })
    expect(probe.pragma('foreign_key_check')).toEqual([])
    probe.exec('DROP TRIGGER fault')
  } finally {
    probe.close()
  }
  const app = await createServer({ dbPath })
  try {
    const s = (await app.inject('/api/state')).json<State>()
    expect(s.orders.find((o) => o.id === 'o1')).toMatchObject({
      check: { id: 'check1', status: 'paid' },
      payment: { id: 'pay1', paid: 1295 },
    })
    expect(s.tickets).toEqual([])
    expect(
      (await app.inject({ method: 'POST', url: '/api/commands', payload: oldSend })).json(),
    ).toEqual({ ok: true, result: oldReceipt })
  } finally {
    await app.close()
  }
})
