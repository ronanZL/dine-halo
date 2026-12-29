import Database from 'better-sqlite3'
import { expect, it } from 'vitest'
import { makeM1, oldReceipt, oldReport, oldSend } from './m1-fixture.ts'
import {
  autoClear,
  useFixture,
  file,
  restart,
  ok,
  fail,
  add,
  base,
  state,
  start,
  close,
  send,
} from './harness.ts'

// Compare the original columns byte-for-byte (including JSON), before and after M2 activity.
function history(path: string) {
  const db = new Database(path, { readonly: true })
  try {
    expect(db.pragma('integrity_check', { simple: true })).toBe('ok')
    expect(db.pragma('foreign_key_check')).toEqual([])
    return [
      db.prepare("SELECT * FROM days WHERE id='d1'").all(),
      db.prepare("SELECT * FROM orders WHERE id='o1'").all(),
      db.prepare("SELECT id,item_id,snapshot,total,tax FROM portions WHERE id='p1'").all(),
      db
        .prepare(
          "SELECT id,order_id,portion_id,command_id,created,status FROM tasks WHERE order_id='o1'",
        )
        .all(),
      db.prepare("SELECT * FROM commands WHERE id='send1'").all(),
      db.prepare("SELECT id,order_id,due,status FROM checks WHERE order_id='o1'").all(),
      db.prepare("SELECT * FROM payments WHERE check_id='check1'").all(),
    ]
  } finally {
    db.close()
  }
}

// The standalone workspace runner does not inherit the root timeout for repeated Worker starts.
it(
  '16 → 1 → 2: upgrade M1 and restart, use A03 again and reconcile both days after restart',
  { timeout: 15_000 },
  async () => {
    const baseline = await useFixture(async (path) => {
      await makeM1(path, 'same')
      return history(path)
    })
    const first = await state()
    await restart()
    expect(await state()).toEqual(first)
    expect(history(file)).toEqual(baseline)
    expect(await ok(oldSend)).toEqual(oldReceipt)
    expect(first.tasks).toMatchObject([{ id: 'task1', portionId: 'p1', snapshot: { total: 1295 } }])
    expect(first.stock.every((s) => s.remaining === 20)).toBe(true)
    // Close the outstanding M1 draft through normal commands before reusing the table.
    const draft = { orderId: 'o2', dayId: 'd2' }
    await ok({ ...base(), ...draft, kind: 'cancelPortion', version: 2, portionId: 'p2' })
    await ok({ ...base(), ...draft, kind: 'cancelDraft', version: 3 })
    await ok(close('d2'))
    await autoClear()
    const r = await start()
    const a = (await ok({ ...add(r), seatNo: 1 })).portionId!
    const b = (await ok({ ...add({ ...r, version: 2 }, ['hot', 'fried']), seatNo: 2 })).portionId!
    const order = async () => (await state()).orders.find((o) => o.id === r.orderId)!
    const before = await order()
    expect(before).toMatchObject({
      total: 2740,
      check: null,
      portions: [
        { id: a, seatNo: 1, total: 1295 },
        { id: b, seatNo: 2, total: 1445 },
      ],
    })
    const edit = (version: number, rice: string) =>
      ok({
        ...base(),
        ...r,
        version,
        kind: 'editPortion',
        portionId: b,
        seatNo: 2,
        choices: ['hot', rice],
      })
    await edit(3, 'white')
    expect((await order()).total).toBe(2590)
    await edit(4, 'fried')
    expect((await order()).portions).toEqual(before.portions)
    expect((await state()).tasks).toEqual(first.tasks)
    expect((await state()).stock).toEqual(first.stock)
    const checkId = (await ok(send({ ...r, version: 5 }, a, b))).checkId!
    const tea = (await ok({ ...add({ ...r, version: 6 }, []), code: 'T01' })).portionId!
    expect(await order()).toMatchObject({
      total: 2990,
      unsentCount: 1,
      check: { id: checkId, due: 2740 },
    })
    const cash = { ...base(), ...r, version: 7, kind: 'cash' as const, checkId, tendered: 3000 }
    await fail(cash, 'UNSENT')
    const second = send({ ...r, version: 7 }, tea)
    const result = await ok(second)
    expect(result).toMatchObject({ checkId, batchNo: 2, portionIds: [tea] })
    const pay = { ...cash, ...base(), version: 8 }
    const paid = await ok(pay)
    expect(paid.change).toBe(10)
    await ok(close(r.dayId))
    await restart()
    const final = await state()
    expect(await ok(oldSend)).toEqual(oldReceipt)
    expect(await ok(second)).toEqual(result)
    expect(await ok(pay)).toEqual(paid)
    expect(await state()).toEqual(final)
    expect(final.days.find((d) => d.id === 'd1')?.report).toEqual(oldReport)
    expect(final.days.find((d) => d.id === r.dayId)?.report).toEqual({
      metrics: expect.objectContaining({ checks: 1, payments: 1 }),
      orders: 1,
      subtotal: 2990,
      tax: 0,
      due: 2990,
      tendered: 3000,
      change: 10,
      net: 2990,
    })
    expect(final.orders.find((o) => o.id === 'o1')).toEqual(first.orders.find((o) => o.id === 'o1'))
    expect(await order()).toMatchObject({
      status: 'paid',
      check: { id: checkId, due: 2990, status: 'paid' },
      payment: { paid: 2990, change: 10 },
    })
    expect(final.tasks).toMatchObject([
      first.tasks[0]!,
      { portionId: a, batchNo: 1 },
      { portionId: b, batchNo: 1 },
      { portionId: tea, batchNo: 2, seatNo: null },
    ])
    expect(final.tickets).toEqual([])
    expect(history(file)).toEqual(baseline)
    const db = new Database(file, { readonly: true })
    try {
      expect(db.prepare('SELECT portion_id FROM stock_debits ORDER BY rowid').pluck().all()).toEqual([
        a,
        b,
        tea,
      ])
      expect(db.prepare('SELECT count(*) FROM payments').pluck().get()).toBe(2)
      expect(db.prepare('SELECT count(*) FROM assignments WHERE released IS NULL').pluck().get()).toBe(0)
    } finally {
      db.close()
    }
  },
)
