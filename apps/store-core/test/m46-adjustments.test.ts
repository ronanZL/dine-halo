import { demoManager } from '@dinehalo/contracts'
import { expect, it } from 'vitest'
import { base, fail, ok, send, start, state, type Ref, add, restart } from './harness.ts'
import { command, equal, item, live, menuWith, plan, totals, discount } from './split-fixture.ts'

const approval = { approvedBy: demoManager, reason: 'Correction' } as const
async function payFirst(r: Ref) {
  const split = await plan()
  const bill = split.bills[0]!
  return ok({
    ...base(),
    dayId: r.dayId,
    kind: 'payBills',
    planId: split.id,
    quote: split.quote!,
    billIds: [bill.id],
    tendered: bill.total,
  })
}

async function remove(r: Ref, portionId: string) {
  return { ...base(), ...(await live(r)), ...approval, kind: 'cancelPortion' as const, portionId }
}

it('C02 C04 adds tea, returns unpaid food and settles on the last return without a zero payment', async () => {
  const r = await start()
  await menuWith(['D12', 3300], ['D18', 300], ['T01', 250])
  const paid = await item(r, 'D12'),
    food = await item(r, 'D18')
  await ok(send(await live(r), paid, food))
  await ok(await command([r], [{ portionIds: [paid] }, { portionIds: [food] }]))
  await payFirst(r)
  const before = await state()
  await fail(
    {
      ...base(),
      ...(await live(r)),
      kind: 'cash',
      checkId: before.orders[0]!.check!.id,
      tendered: 3600,
    },
    'PAID_LOCK',
  )
  await fail(await remove(r, paid), 'PAID_LOCK')
  const tea = await item(r, 'T01')
  await ok(send(await live(r), tea))
  await ok(await remove(r, food))
  expect((await plan()).confirmed).toBe(false)
  await ok(await command([r], [{ portionIds: [tea] }]))
  expect(await totals()).toEqual([250])
  const last = await remove(r, tea)
  const receipt = await ok(last)
  await restart()
  expect(await ok(last)).toEqual(receipt)
  const after = await state()
  expect(after.settlements).toEqual(before.settlements)
  expect(after.settlements).toMatchObject([{ paid: 3300 }])
  expect(after.tickets).toHaveLength(2)
  expect(after.dining!.sessions[0]!.settledAt).toBeTruthy()
  expect(after.orders[0]!.status).toBe('paid')
})

it('C07 accepts a preparation-only change but never changes paid price, seat, discount or kitchen quantity', async () => {
  const r = await start()
  await menuWith(['C12', 4800], ['T01', 200])
  const duck = await item(r, 'C12', { choices: ['egg', 'white'], seatNo: 1 })
  await ok(send(await live(r), duck))
  const share = {
    ...equal([duck], 0, 1),
    method: 'weights' as const,
    targets: [
      { bill: 0, value: 1 },
      { bill: 1, value: 3 },
    ],
  }
  await ok(await command([r], [{ portionIds: [] }, { portionIds: [] }], share))
  await payFirst(r)
  const before = await state()
  const edit = async () => ({
    ...base(),
    ...(await live(r)),
    ...approval,
    kind: 'editPortion' as const,
    portionId: duck,
    seatNo: 1,
  })
  await ok({ ...(await edit()), choices: ['hot', 'white'] })
  const updated = await state()
  expect(updated.tickets).toHaveLength(1)
  expect(updated.tasks).toEqual(before.tasks)
  expect(updated.stock).toEqual(before.stock)
  expect(updated.settlements).toEqual(before.settlements)
  expect(updated.splits![0]!.bills).toEqual(before.splits![0]!.bills)
  expect(await totals()).toEqual([3600])
  await fail({ ...(await edit()), choices: ['hot', 'fried'] }, 'PAID_LOCK')
  await fail({ ...(await edit()), seatNo: 2 }, 'PAID_LOCK')
  await fail(await remove(r, duck), 'PAID_LOCK')
  await fail(
    {
      ...base(),
      ...(await live(r)),
      ...approval,
      kind: 'discount',
      portionId: duck,
      mode: 'fixed',
      value: 1,
    },
    'PAID_LOCK',
  )
  const extra = await item(r, 'T01')
  await ok(send(await live(r), extra))
  await ok(await command([r], [{ portionIds: [duck, extra] }]))
  expect(await totals()).toEqual([3800])
})

for (const tax of [0, 1000]) {
  it(
    'C03 C09 freezes the original discount and returns its exact stored tax at ' + tax + ' bps',
    async () => {
      const r = await start()
      await menuWith(['D12', 5000, 0], ['D18', 3000, 0], ['T01', 2000, tax], ['A01', 2000, 0])
      const paid = await item(r, 'D12'),
        kept = await item(r, 'D18'),
        returned = await item(r, 'T01')
      await ok(send(await live(r), paid, kept, returned))
      await discount(r, 2000)
      await fail(add(await live(r)), 'DISCOUNT_LOCK')
      await fail(await remove(r, returned), 'DISCOUNT_LOCK')
      await ok(await command([r], [{ portionIds: [paid] }, { portionIds: [kept, returned] }]))
      await payFirst(r)
      const before = await state()
      expect(before.settlements).toMatchObject([{ paid: 4000 }])
      await fail(
        { ...base(), ...(await live(r)), ...approval, kind: 'discount', mode: 'remove', value: 0 },
        'PAID_LOCK',
      )
      await fail(add(await live(r)), 'DISCOUNT_LOCK')
      const child = await ok({ ...base(), ...(await live(r)), kind: 'addOn' })
      const ref = { ...r, orderId: child.entityId }
      const extra = await item(ref, 'A01')
      await ok(send(await live(ref), extra))
      const receipt = await ok(await remove(r, returned))
      expect(receipt.portionId).toBe(returned)
      const after = await state()
      expect(after.settlements).toEqual(before.settlements)
      const original = after.orders.find((o) => o.id === r.orderId)!
      for (const id of [paid, kept])
        expect(original.portions.find((p) => p.id === id)).toEqual(
          before.orders[0]!.portions.find((p) => p.id === id),
        )
      const added = after.orders.find((o) => o.id === ref.orderId)!
      expect(added.portions[0]?.discount).toBeUndefined()
      expect(added.check!.due).toBe(2000)
      expect(before.orders[0]!.check!.due - original.check!.due).toBe(tax ? 1760 : 1600)
      expect((await plan()).bills.reduce((sum, b) => sum + b.total, 0) + added.check!.due).toBe(4400)
      await ok(await command([r], [{ portionIds: [kept] }]))
      const payExtra = async () =>
        ok({ ...base(), ...(await live(ref)), kind: 'cash', checkId: added.check!.id, tendered: 2000 })
      if (tax) await payExtra()
      else await payFirst(r)
      const occupied = (await state()).dining!.sessions[0]!
      expect(occupied.settledAt).toBeNull()
      expect(occupied.orderId).toBe(tax ? r.orderId : ref.orderId)
      if (tax) await payFirst(r)
      else await payExtra()
      expect((await state()).dining!.sessions[0]!.settledAt).toBeTruthy()
    },
  )
}

it('C11 a custom split returns to pending on repricing while the unrelated paid share stays fixed', async () => {
  const r = await start()
  const paid = await item(r, 'T01')
  const meal = await item(r, 'C12', { choices: ['egg', 'white'] })
  await ok(send(await live(r), paid, meal))
  const amounts = {
    ...equal([meal], 1, 2),
    method: 'amounts' as const,
    targets: [
      { bill: 1, value: 600 },
      { bill: 2, value: 695 },
    ],
  }
  await ok(await command([r], [{ portionIds: [paid] }, { portionIds: [] }, { portionIds: [] }], amounts))
  await payFirst(r)
  const before = await state()
  await ok({
    ...base(),
    ...(await live(r)),
    ...approval,
    kind: 'editPortion',
    seatNo: null,
    portionId: meal,
    choices: ['egg', 'fried'],
  })
  const after = await state()
  expect(after.settlements).toEqual(before.settlements)
  expect(after.splits).toMatchObject([{ confirmed: false, unassigned: [meal] }])
  expect(after.orders[0]!.portions.find((p) => p.id === meal)?.total).toBe(1445)
})

it('C11 only the affected unpaid bill changes on a return', async () => {
  const r = await start()
  await menuWith(['D12', 3300], ['D18', 1500], ['T01', 1600], ['A01', 2900], ['C12', 3200])
  const a = await item(r, 'D12'),
    b = await item(r, 'D18'),
    x = await item(r, 'T01'),
    c = await item(r, 'A01'),
    d = await item(r, 'C12', { choices: ['egg', 'white'] })
  await ok(send(await live(r), a, b, x, c, d))
  await ok(
    await command(
      [r],
      [[a], [b, x], [c], [d]].map((portionIds) => ({ portionIds })),
    ),
  )
  await payFirst(r)
  const previous = await plan()
  await ok(await remove(r, x))
  expect(await totals()).toEqual([1500, 2900, 3200])
  expect((await plan()).bills.slice(1)).toEqual(previous.bills.slice(1))
})

it('C06 permits unpaid seat correction and charges only the rice upgrade after $33 paid', async () => {
  const r = await start()
  await menuWith(['D12', 3300], ['C12', 9200], ['T01', 300])
  const paid = await item(r, 'D12')
  const meal = await item(r, 'C12', { choices: ['egg', 'white'] })
  await ok(send(await live(r), paid, meal))
  await ok(await command([r], [{ portionIds: [paid] }, { portionIds: [meal] }]))
  await payFirst(r)
  const tea = await item(r, 'T01')
  await ok(send(await live(r), tea))
  const edit = async () => ({
    ...base(),
    ...(await live(r)),
    kind: 'editPortion' as const,
    portionId: meal,
    seatNo: 2,
    ...approval,
  })
  await ok(await edit())
  expect((await state()).tickets).toHaveLength(0)
  await ok({ ...(await edit()), choices: ['egg', 'fried'] })
  const after = await state()
  expect(after.tickets).toHaveLength(1)
  expect(after.tasks).toHaveLength(3)
  expect(after.orders[0]!.portions.find((p) => p.id === meal)).toMatchObject({ total: 9350, seatNo: 2 })
  await ok(await command([r], [{ portionIds: [meal, tea] }]))
  expect(await totals()).toEqual([9650])
})

for (const scope of ['item', 'bill']) {
  it(
    'C10 ' + scope + ' discount excludes a partially paid dish, rejects stacking and missing approval',
    async () => {
      const r = await start()
      await menuWith(['D12', 4800], ['T01', 1600])
      const duck = await item(r, 'D12'),
        tea = await item(r, 'T01')
      await ok(send(await live(r), duck, tea))
      const share = {
        ...equal([duck], 0, 1),
        method: 'weights' as const,
        targets: [
          { bill: 0, value: 1 },
          { bill: 1, value: 3 },
        ],
      }
      await ok(await command([r], [{ portionIds: [] }, { portionIds: [tea] }], share))
      await payFirst(r)
      const billId = (await plan()).bills[0]!.id
      const apply = async () => ({
        ...base(),
        ...(await live(r)),
        kind: 'discount' as const,
        mode: 'percent' as const,
        value: 1000,
        ...(scope === 'bill' ? { billId } : { portionId: tea }),
      })
      await fail(await apply(), 'APPROVAL_REQUIRED')
      await ok({ ...(await apply()), ...approval })
      const after = await state()
      expect(after.orders[0]!.portions.find((p) => p.id === tea)).toMatchObject({
        discount: 160,
        total: 1440,
      })
      expect(after.orders[0]!.portions.find((p) => p.id === duck)?.discount).toBeUndefined()
      expect(await totals()).toEqual([5040])
      await fail({ ...(await apply()), ...approval }, 'DISCOUNT_LOCK')
    },
  )
}
