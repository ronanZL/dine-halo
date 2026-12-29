import Database from 'better-sqlite3'
import { expect, it } from 'vitest'
import {
  autoClear,
  add,
  base,
  close,
  fail,
  file,
  ok,
  restart,
  send,
  sql,
  start,
  state,
} from './harness.ts'

async function sent() {
  const r = await start()
  const portionId = (await ok(add(r))).portionId!
  const bill = await ok(send({ ...r, version: 2 }, portionId))
  return { r, portionId, checkId: bill.checkId!, bill }
}

it('012: frozen shares, check versions, stale cash and nested replay across close', async () => {
  await autoClear()
  const { r, portionId, checkId, bill } = await sent()
  expect(bill.checkVersion).toBe(1)
  const second = (await ok(add({ ...r, version: 3 }, ['hot', 'fried']))).portionId!
  const receipt = await ok(send({ ...r, version: 4 }, second))
  expect(receipt.checkVersion).toBe(2)
  expect((await state()).orders[0]?.check).toMatchObject({
    version: 2,
    due: 2740,
    allocations: expect.arrayContaining([
      { portionId, subtotal: 1295, discount: 0, tax: 0, total: 1295 },
      { portionId: second, subtotal: 1445, discount: 0, tax: 0, total: 1445 },
    ]),
  })
  const cash = {
    ...base(),
    ...r,
    version: 5,
    kind: 'cash' as const,
    checkId,
    expectedCheck: { version: 2, due: 2740 },
    tendered: 3000,
  }
  await fail({ ...cash, ...base(), expectedCheck: { version: 1, due: 2740 } }, 'VERSION_CONFLICT')
  await fail({ ...cash, ...base(), expectedCheck: { version: 2, due: 2741 } }, 'VERSION_CONFLICT')
  const paid = await ok(cash)
  expect(paid).toMatchObject({ checkVersion: 3, change: 260, settlements: [{ checkId, amount: 2740 }] })
  await ok(close(r.dayId))
  await restart()
  expect(await ok({ ...cash, expectedCheck: { due: 2740, version: 2 } })).toEqual(paid)
  await fail({ ...cash, expectedCheck: { version: 2, due: 2741 } }, 'COMMAND_MISMATCH')
  expect((await state()).orders[0]?.payment).toMatchObject({ allocations: paid.settlements })
})

it('012: interrupted payment allocation rolls back order, receipt, table and cash', async () => {
  const { r, checkId } = await sent()
  const cash = { ...base(), ...r, version: 3, kind: 'cash' as const, checkId, tendered: 1300 }
  sql("CREATE TRIGGER stop BEFORE INSERT ON payment_allocations BEGIN SELECT RAISE(ABORT,'stop'); END")
  await fail(cash, 'INTERNAL')
  await restart()
  expect((await state()).orders[0]).toMatchObject({
    version: 3,
    status: 'sent',
    payment: null,
    check: { version: 1, status: 'open' },
  })
  sql('DROP TRIGGER stop')
  expect((await ok(cash)).change).toBe(5)
})

it('012: a session can return to its original table without duplicating orders', async () => {
  await start()
  const db = new Database(file)
  try {
    const move = db.prepare(
      'INSERT INTO assignments(session_id,table_id,assigned) SELECT id,?,started FROM sessions',
    )
    expect(() => move.run('A03')).toThrow()
    for (const table of ['A02', 'A03']) {
      db.exec('UPDATE assignments SET released=assigned WHERE released IS NULL')
      move.run(table)
      expect((await state()).orders.map((o) => o.tableId)).toEqual([table])
    }
  } finally {
    db.close()
  }
})

it('012: legacy commands cannot mutate a split order or settle an arbitrary check', async () => {
  const { r, checkId } = await sent()
  sql(`UPDATE checks SET due=600;
       UPDATE check_allocations SET subtotal=600,total=600;
       INSERT INTO checks(id,order_id,due,status) SELECT 'other',id,695,'open' FROM orders;
       INSERT INTO check_allocations SELECT 'other',id,695,0,0,695 FROM portions;`)
  expect((await state()).orders[0]?.check).toBeNull()
  await fail({ ...base(), ...r, version: 3, kind: 'cash', checkId, tendered: 1300 }, 'INVALID_STATE')
  await fail(add({ ...r, version: 3 }), 'INVALID_STATE')
  const db = new Database(file)
  try {
    expect(db.prepare('SELECT due FROM checks ORDER BY due').pluck().all()).toEqual([600, 695])
    db.exec(`INSERT INTO payments SELECT 'grouped',id,'cash',1300,1295,5,'2026-12-28T12:00:00Z' FROM checks WHERE due=600;
      INSERT INTO payment_allocations SELECT 'grouped',id,due FROM checks`)
    expect(db.prepare('SELECT sum(amount) FROM payment_allocations').pluck().get()).toBe(1295)
    expect(() => db.exec("INSERT INTO payment_allocations VALUES('grouped','other',695)")).toThrow()
    expect(db.pragma('foreign_key_check')).toEqual([])
  } finally {
    db.close()
  }
})

it('012: missing or unbalanced allocations cannot be collected or sealed', async () => {
  await autoClear()
  const { r, checkId } = await sent()
  const command = { ...base(), ...r, version: 3, kind: 'cash' as const, checkId, tendered: 1300 }
  sql('UPDATE check_allocations SET subtotal=1300,discount=5')
  await fail(command, 'INVALID_STATE')
  sql('UPDATE check_allocations SET subtotal=1295,discount=0')
  await ok(command)
  sql('UPDATE payment_allocations SET amount=1294')
  await fail(close(r.dayId), 'UNFINISHED')
  sql('UPDATE payment_allocations SET amount=1295; DELETE FROM check_allocations')
  await fail(close(r.dayId), 'UNFINISHED')
  expect((await state()).days[0]?.closed).toBeNull()
})
