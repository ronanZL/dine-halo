import { demoManager } from '@dinehalo/contracts'
import { expect, it } from 'vitest'
import { base, fail, ok, restart, send, sql, start, state, type Ref } from './harness.ts'
import { command, discount, empty, equal, item, live, menuWith, plan, totals } from './split-fixture.ts'

async function payFirst(r: Ref) {
  const p = await plan()
  return ok({
    ...base(),
    kind: 'payBills',
    dayId: r.dayId,
    planId: p.id,
    quote: p.quote!,
    billIds: [p.bills[0]!.id],
    tendered: p.bills[0]!.total,
  })
}

async function remove(r: Ref, portionId: string) {
  return ok({
    ...base(),
    ...(await live(r)),
    kind: 'cancelPortion',
    portionId,
    reason: 'Demo return',
    approvedBy: demoManager,
  })
}

it('B07 rejects a separate zero-dollar bill when a frozen whole discount pays for one item', async () => {
  const r = await start()
  await menuWith(['D12', 100], ['T01', 1])
  const main = await item(r, 'D12'),
    tea = await item(r, 'T01')
  await ok(send(await live(r), main, tea))
  await discount(r, 100)
  expect((await state()).orders[0]!.portions.find((p) => p.id === tea)?.total).toBe(0)
  const before = await state()
  await fail(await command([r], [{ portionIds: [main] }, { portionIds: [tea] }]), 'INVALID_SPLIT')
  expect((await state()).splits).toEqual(before.splits)
  await ok(await command([r], [{ portionIds: [main, tea] }]))
  await payFirst(r)
  expect((await state()).settlements).toMatchObject([
    { paid: 1, bills: [{ subtotal: 101, discount: 100, total: 1 }] },
  ])
})

it('C04 resolves the last held item after returning all unpaid sent food without an extra payment', async () => {
  const r = await start()
  const paid = await item(r, 'D12'),
    unpaid = await item(r, 'T01')
  await ok(send(await live(r), paid, unpaid))
  await ok(await command([r], [{ portionIds: [paid] }, { portionIds: [unpaid] }]))
  await payFirst(r)
  const before = await state()
  const held = await item(r, 'T01')
  await ok({ ...base(), ...(await live(r)), kind: 'holdPortion', portionId: held })
  await remove(r, unpaid)
  expect((await state()).dining!.sessions[0]!.settledAt).toBeNull()
  await remove(r, held)
  await restart()
  const after = await state()
  expect(after.dining!.sessions[0]!.settledAt).toBeTruthy()
  expect(after.orders[0]!.status).toBe('paid')
  const changes = after.audit.filter((a) => a.kind === 'cancelPortion' && a.outcome === 'success')
  expect(changes).toHaveLength(2)
  expect(changes.filter((a) => JSON.parse(a.detail).transition === 'sent -> paid')).toHaveLength(1)
  expect(after.settlements).toEqual(before.settlements)
  expect(after.tickets).toHaveLength(1)
  expect(after.splits).toEqual([])
})

it.each([2, 3, 4])(
  'B23 preserves full discounts and all paid components when re-confirming %i guest shares',
  async (count) => {
    const r = await start()
    await menuWith(['D12', 1000], ['T01', 10])
    const main = await item(r, 'D12'),
      tea = await item(r, 'T01')
    await ok(send(await live(r), main, tea))
    await discount(r, 1000)
    await ok(
      await command(
        [r],
        empty(count),
        equal([main, tea], ...Array.from({ length: count }, (_, i) => i)),
      ),
    )
    await payFirst(r)
    const frozen = (await state()).settlements![0]!
    const unpaid = await totals()
    const next = await plan()
    const bills = next.bills.map(({ id, portionIds }) => ({ id, portionIds }))
    await ok(await command([r], bills, ...(next.rules ?? [])))
    expect(await totals()).toEqual(unpaid)
    for (let i = 1; i < count; i++) await payFirst(r)
    const receipts = (await state()).settlements!
    expect(receipts.find((p) => p.id === frozen.id)).toEqual(frozen)
    expect(receipts.reduce((sum, p) => sum + p.paid, 0)).toBe(10)
    expect(receipts.flatMap((p) => p.bills).reduce((sum, b) => sum + b.discount, 0)).toBe(1000)
  },
)

it('B07 keeps automatic by-seat grouping editable until the discounted seat shares a payable bill', async () => {
  const r = await start()
  await ok({ ...base(), kind: 'splitMode', previous: 'table', mode: 'seat' })
  await menuWith(['D12', 100], ['T01', 1])
  const main = await item(r, 'D12', { seatNo: 1 }),
    tea = await item(r, 'T01', { seatNo: 2 })
  await ok(send(await live(r), main, tea))
  expect((await plan()).confirmed).toBe(true)
  await discount(r, 100)
  expect(await totals()).toEqual([1, 0])
  expect((await plan()).confirmed).toBe(false)
  await fail(
    {
      ...base(),
      ...(await live(r)),
      kind: 'cash',
      checkId: (await state()).orders[0]!.check!.id,
      tendered: 1,
    },
    'SPLIT_INCOMPLETE',
  )
  await ok(await command([r], [{ portionIds: [main, tea] }]))
  await payFirst(r)
  expect((await state()).settlements).toMatchObject([{ paid: 1 }])
})

it('B07 a zero-price legacy portion cannot create a zero cash receipt, but can follow a paid dish', async () => {
  const r = await start()
  const tea = await item(r, 'T01')
  // The current menu disallows zero base prices. Exercise a stored zero quote.
  sql(
    "UPDATE portions SET total=0, tax=0, snapshot=json_set(snapshot,'$.base',0,'$.subtotal',0,'$.tax',0,'$.total',0)",
  )
  await ok(send(await live(r), tea))
  const checkId = (await state()).orders[0]!.check!.id
  await fail({ ...base(), ...(await live(r)), kind: 'cash', checkId, tendered: 10 }, 'INVALID_STATE')
  expect((await state()).orders[0]!.payment).toBeNull()
  const main = await item(r, 'D12')
  await ok(send(await live(r), main))
  await ok(await command([r], empty(2), equal([tea, main], 0, 1)))
  await payFirst(r)
  await payFirst(r)
  expect((await state()).settlements!.reduce((sum, p) => sum + p.paid, 0)).toBe(1495)
})
