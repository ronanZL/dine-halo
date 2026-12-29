import { demoManager } from '@dinehalo/contracts'
import { demoMenu } from '@dinehalo/pricing'
import { expect, it } from 'vitest'
import { app, base, fail, ok, restart, send, start, state, type Ref } from './harness.ts'
import { command, discount, empty, item, live, menuWith, other, plan, totals } from './split-fixture.ts'

const approval = { approvedBy: demoManager, reason: 'Demo correction' } as const
async function cash(r: Ref, tendered: number) {
  const p = await plan()
  return {
    ...base(),
    kind: 'payBills' as const,
    dayId: r.dayId,
    planId: p.id,
    quote: p.quote!,
    billIds: [p.bills[0]!.id],
    tendered,
  }
}
async function separate(r: Ref, ...ids: string[]) {
  await ok(
    await command(
      [r],
      ids.map((portionId) => ({ portionIds: [portionId] })),
    ),
  )
}
it('C13 another station cannot reuse an unacknowledged bill, but can collect an independent one', async () => {
  const r = await start()
  const a = await item(r, 'C12', { choices: ['egg', 'white'], seatNo: 1 })
  const b = await item(r, 'T01')
  await ok(send(await live(r), a, b))
  await separate(r, a, b)
  const first = { ...(await cash(r, 1295)), requireReceipt: true }
  const second = { ...(await cash(r, 250)), billIds: [(await plan()).bills[1]!.id], terminal: 'POS-02' }
  const result = await ok(first)
  await restart()
  const ref = { ...base(), ...(await live(r)), ...approval, terminal: 'POS-02' }
  await fail({ ...first, ...base(), terminal: ref.terminal }, 'VERSION_CONFLICT')
  await fail(
    { ...ref, kind: 'editPortion', portionId: a, choices: ['egg', 'fried'], seatNo: 1 },
    'PAID_LOCK',
  )
  await fail({ ...ref, ...base(), kind: 'cancelPortion', portionId: a }, 'PAID_LOCK')
  await fail(
    { ...(await command([r], [{ id: first.billIds[0]!, portionIds: [b] }])), terminal: ref.terminal },
    'INVALID_SPLIT',
  )
  await fail(
    { ...(await command([r], [{ portionIds: [a, b] }])), terminal: ref.terminal },
    'INVALID_SPLIT',
  )
  await ok(second)
  expect((await state()).closing!.pending).toHaveLength(1)
  expect(await ok(first)).toEqual(result)
  await ok({ ...base(), kind: 'confirmCash', dayId: r.dayId, paymentId: result.paymentId! })
  const after = await state()
  expect(after.closing!.pending).toHaveLength(0)
  expect(after.settlements!.map((s) => s.paid).sort((x, y) => x - y)).toEqual([250, 1295])
})

async function lunch() {
  const r = await start()
  await menuWith(['D12', 3300], ['D18', 3100], ['T01', 2900], ['A01', 3200])
  const ids = []
  for (const code of ['D12', 'D18', 'T01', 'A01']) ids.push(await item(r, code))
  await ok(send(await live(r), ...ids))
  await separate(r, ...ids)
  await ok(await cash(r, 3300))
  return { r, ids }
}

it('C03 removes the whole discount before repricing, freezes it at payment and adds tea separately', async () => {
  const r = await start()
  await menuWith(['D12', 1500], ['C12', 1295], ['T01', 250])
  const a = await item(r, 'D12'),
    b = await item(r, 'C12', { choices: ['egg', 'white'] })
  await ok(send(await live(r), a, b))
  await discount(r, 200)
  await separate(r, a, b)
  const upgrade = async () => ({
    ...base(),
    ...(await live(r)),
    ...approval,
    kind: 'editPortion' as const,
    portionId: b,
    choices: ['egg', 'fried'],
    seatNo: null,
  })
  const undo = async () => ({
    ...base(),
    ...(await live(r)),
    ...approval,
    kind: 'discount' as const,
    mode: 'remove' as const,
    value: 0,
  })
  await fail(await upgrade(), 'DISCOUNT_LOCK')
  await ok(await undo())
  expect((await plan()).confirmed).toBe(false)
  await ok(await upgrade())
  await discount(r, 200)
  await separate(r, a, b)
  await ok(await cash(r, (await totals())[0]!))
  const frozen = await state()
  await fail(await undo(), 'PAID_LOCK')
  await fail({ ...(await upgrade()), choices: ['egg', 'white'] }, 'DISCOUNT_LOCK')
  const linked = await ok({ ...base(), ...(await live(r)), kind: 'addOn' })
  const next = { ...r, orderId: linked.entityId }
  const tea = await item(next, 'T01')
  await ok(send(await live(next), tea))
  const after = await state()
  expect(after.orders.find((o) => o.id === next.orderId)).toMatchObject({
    sessionId: frozen.orders[0]!.sessionId,
    check: { due: 250 },
  })
  expect(after.orders.find((o) => o.id === r.orderId)?.portions).toEqual(frozen.orders[0]!.portions)
  expect(after.settlements).toEqual(frozen.settlements)
})

it.each(['existing', 'new'])(
  'C06 routes $3 cola into the %s bill before correcting seat and upgrading rice',
  async (target) => {
    const r = await start()
    const menu = demoMenu()
    menu.lunchHours = '* 00:00-24:00'
    menu.products.find((p) => p.code === 'D12')!.base = 3300
    menu.products.find((p) => p.code === 'C12')!.base = 9200
    Object.assign(
      menu.products.find((p) => p.code === 'T01')!,
      { zh: '可乐', en: 'Cola', base: 300 },
    )
    await ok({
      ...base(),
      ...approval,
      kind: 'activate',
      menu,
      revision: (await state()).catalog.revision,
    })
    const a = await item(r, 'D12'),
      b = await item(r, 'C12', { choices: ['egg', 'white'] })
    await ok(send(await live(r), a, b))
    await separate(r, a, b)
    await ok(await cash(r, 3300))
    const paid = await state()
    const cola = await item(r, 'T01')
    const p = await plan(),
      id = p.bills[0]!.id
    if (target === 'existing')
      await ok({
        ...base(),
        kind: 'assignPending',
        dayId: r.dayId,
        planId: p.id,
        quote: p.quote!,
        portionId: cola,
        billIds: [id],
      })
    await ok(send(await live(r), cola))
    expect((await state()).orders[0]!.check!.due).toBe(9500)
    const bills =
      target === 'existing'
        ? [{ id, portionIds: [b, cola] }]
        : [{ id, portionIds: [b] }, { portionIds: [cola] }]
    if (target === 'existing') expect((await plan()).bills[0]!.portionIds).toContain(cola)
    await ok(await command([r], bills))
    expect(await totals()).toEqual(target === 'existing' ? [9500] : [9200, 300])
    const edit = async () => ({
      ...base(),
      ...(await live(r)),
      ...approval,
      kind: 'editPortion' as const,
      portionId: b,
      seatNo: 2,
    })
    await ok(await edit())
    expect((await state()).tickets).toHaveLength(0)
    await ok({ ...(await edit()), choices: ['egg', 'fried'] })
    const after = await state()
    expect(after.tickets).toHaveLength(1)
    expect(after.orders[0]!.check!.due).toBe(9650)
    expect(await totals()).toEqual(target === 'existing' ? [9650] : [9350, 300])
    expect(after.settlements).toEqual(paid.settlements)
  },
)

it('C08 only an internal note can change for a fully paid chicken lunch', async () => {
  const r = await start()
  const chicken = await item(r, 'C12', { seatNo: 1, choices: ['egg', 'white'] }),
    tea = await item(r, 'T01')
  await ok(send(await live(r), chicken, tea))
  await separate(r, chicken, tea)
  await ok(await cash(r, 1295))
  const before = await state()
  await ok({
    ...base(),
    dayId: r.dayId,
    actor: 'Demo Wu',
    kind: 'notePaid',
    portionId: chicken,
    note: 'Verified',
  })
  const ref = await live(r)
  for (const change of [{ seatNo: 2 }, { seatNo: 1, choices: ['hot', 'white'] }]) {
    await fail(
      { ...base(), ...ref, ...approval, kind: 'editPortion', portionId: chicken, ...change },
      'PAID_LOCK',
    )
  }
  await fail({ ...base(), ...ref, ...approval, kind: 'cancelPortion', portionId: chicken }, 'PAID_LOCK')
  await fail({ ...base(), ...ref, ...approval, kind: 'cancelSent' }, 'PAID_LOCK')
  await fail(await command([r], [{ portionIds: [tea, chicken] }]), 'INVALID_SPLIT')
  const rejected = await app.inject({
    method: 'POST',
    url: '/api/commands',
    payload: { ...base(), ...ref, kind: 'deletePortion', portionId: chicken },
  })
  expect(rejected.statusCode).toBe(400)
  await restart()
  const after = await state()
  expect(after.paidNotes).toMatchObject([
    { actor: 'Demo Wu', at: expect.any(String), portionId: chicken, note: 'Verified' },
  ])
  for (const key of ['orders', 'tasks', 'tickets', 'stock', 'splits', 'settlements'] as const)
    expect(after[key]).toEqual(before[key])
})

it('C12 hands off and joins only the unpaid balance to another table before rejecting cancellation', async () => {
  const { r, ids } = await lunch()
  const before = await state()
  const targets = before.dining!.sessions.map(({ sessionId, version, orderVersion }) => ({
    sessionId,
    version,
    orderVersion,
  }))
  await ok({
    ...base(),
    kind: 'handoff',
    dayId: r.dayId,
    targets,
    policyVersion: 1,
    server: demoManager,
  })
  const b = await other(r)
  const extra = await item(b, 'T01')
  await ok(send(await live(b), extra))
  await ok(await command([r, b], [{ portionIds: [...ids.slice(1), extra] }]))
  await fail({ ...base(), ...(await live(r)), ...approval, kind: 'cancelSent' }, 'PAID_LOCK')
  expect(await totals()).toEqual([12100])
  const after = await state()
  expect(after.orders.find((o) => o.id === r.orderId)?.server).toBe(demoManager)
  expect(after.settlements).toEqual(before.settlements)
  expect(after.settlements).toMatchObject([
    { actor: 'Demo Lin', paid: 3300, bills: [{ lines: [{ tableId: 'A03' }] }] },
  ])
})

async function single() {
  const r = await start()
  await menuWith(['D18', 3100])
  const id = await item(r, 'D18')
  await ok(send(await live(r), id))
  await separate(r, id)
  return { r, id }
}
it('C15 rejects $20 on $31 then pays only the first $20 of a new $20/$11 allocation', async () => {
  const { r, id } = await single()
  await fail(await cash(r, 2000), 'INSUFFICIENT')
  expect((await state()).settlements).toHaveLength(0)
  await ok(
    await command([r], empty(2), {
      method: 'amounts',
      portionIds: [id],
      targets: [
        { bill: 0, value: 2000 },
        { bill: 1, value: 1100 },
      ],
    }),
  )
  expect(await totals()).toEqual([2000, 1100])
  await ok(await cash(r, 2000))
  expect(await totals()).toEqual([1100])
  expect((await state()).settlements).toMatchObject([{ paid: 2000, change: 0 }])
})

it('C18 requires explicit review for $69 change on a $31 bill at a $50 threshold', async () => {
  const { r } = await single()
  await ok({ ...base(), kind: 'changeLimit', previous: 5000, amount: 4900 })
  await ok({ ...base(), kind: 'changeLimit', previous: 4900, amount: 5000 })
  await fail(await cash(r, 10000), 'CHANGE_REVIEW')
  expect((await state()).settlements).toHaveLength(0)
  await ok({ ...(await cash(r, 10000)), reviewed: true })
  expect((await state()).settlements).toMatchObject([{ tendered: 10000, paid: 3100, change: 6900 }])
})

it('C19 follows $33 with a $40 tender for $31 and keeps the remaining $61 open', async () => {
  const { r } = await lunch()
  const current = await plan()
  const second = await cash(r, 4000)
  const receipt = await ok(second)
  expect(receipt.change).toBe(900)
  await fail({ ...base(), ...(await live(r)), ...approval, kind: 'cancelSent' }, 'PAID_LOCK')
  await restart()
  expect(await ok(second)).toEqual(receipt)
  const after = await state()
  expect(after.settlements).toHaveLength(2)
  expect(after.orders[0]).toMatchObject({ splitPaid: 6400, check: { due: 6100 } })
  expect(after.settlements!.find((s) => s.id === receipt.paymentId)).toMatchObject({
    tendered: 4000,
    change: 900,
    paid: 3100,
    bills: [{ id: current.bills[0]!.id, total: 3100, lines: [{ orderId: r.orderId, tableId: 'A03' }] }],
  })
  expect(await totals()).toEqual([2900, 3200])
})
