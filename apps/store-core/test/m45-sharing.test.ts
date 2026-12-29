import { expect, it } from 'vitest'
import type { State } from '@dinehalo/contracts'
import type { ShareRule } from '@dinehalo/pricing'
import { base, fail, ok, post, restart, send, sql, start, state } from './harness.ts'
import {
  command,
  empty,
  equal,
  discount,
  friedRice,
  other,
  item,
  live,
  menuWith,
  plan,
  totals,
} from './split-fixture.ts'
async function unchanged(before: State) {
  const after = await state()
  for (const k of ['orders', 'tasks', 'tickets', 'splits', 'stock', 'dining', 'groups'] as const)
    expect(after[k]).toEqual(before[k])
}
async function conserved(before: State) {
  const after = await state(),
    split = after.splits![0]!
  for (const k of ['stock', 'tasks', 'tickets'] as const) expect(after[k]).toEqual(before[k])
  const pieces = split.bills.flatMap((b) => b.pieces!)
  for (const order of before.orders) {
    expect(after.orders.find((o) => o.id === order.id)?.check).toEqual(order.check)
    for (const a of order.check!.allocations) {
      const shares = pieces.filter((p) => p.portionId === a.portionId)
      for (const key of ['subtotal', 'discount', 'tax', 'total'] as const)
        expect(shares.reduce((sum, p) => sum + p[key], 0)).toBe(a[key])
    }
  }
  for (const p of pieces) {
    expect(p.total).toBe(p.subtotal - p.discount + p.tax)
    expect(p.subtotal).toBeGreaterThanOrEqual(p.discount)
    expect(p.tax).toBeGreaterThanOrEqual(0)
  }
}

it('B04 B06 conserves frozen tax and discount by portion and rounds at the selected total', async () => {
  const r = await start()
  await menuWith(['C12', 1295, 825])
  const ids = await friedRice(r)
  await discount(r, 200)
  const before = await state()
  await ok(
    await command(
      [r],
      ids.map((id) => ({ portionIds: [id] })),
    ),
  )
  expect(await totals()).toEqual([1299, 1451])
  await menuWith(['C12', 1795, 0])
  await ok(await command([r], empty(3), equal(ids, 0, 1, 2)))
  expect(await totals()).toEqual([917, 917, 916])
  await restart()
  await conserved(before)
})

it('B04 F02 divides $27.40 exactly, replays after restart and rejects a changed nested target', async () => {
  const r = await start()
  const ids = await friedRice(r)
  const before = await state()
  const cmd = await command([r], empty(3), equal(ids, 0, 1, 2))
  const receipt = await ok(cmd)
  expect(await totals()).toEqual([914, 913, 913])
  const saved = await plan()
  await restart()
  expect(await ok(cmd)).toEqual(receipt)
  await fail({ ...cmd, rules: [equal(ids, 1, 0, 2)] }, 'COMMAND_MISMATCH')
  expect(await plan()).toEqual(saved)
  await conserved(before)
})

it('E02 combines the two first seats and shares only $12.01 between the two second seats', async () => {
  const a = await start(),
    b = await other(a)
  await menuWith(['D12', 1000], ['D18', 1100], ['T01', 1200], ['A01', 1300], ['C12', 1201])
  const x = await item(a, 'D12', { seatNo: 1 }),
    y = await item(a, 'D18', { seatNo: 2 })
  const z = await item(b, 'T01', { seatNo: 1 }),
    w = await item(b, 'A01', { seatNo: 2 })
  await ok(send(await live(a), x, y))
  await ok(send(await live(b), z, w))
  const targets = (await state()).dining!.sessions.map(({ sessionId, version, orderVersion }) => ({
    sessionId,
    version,
    orderVersion,
  }))
  await ok({ ...base(), dayId: a.dayId, kind: 'mergeTables', targets })
  const shared = await item(a, 'C12', { choices: ['egg', 'white'], shared: true })
  await ok(send(await live(a), shared))
  const before = await state()
  await ok(
    await command(
      [a, b],
      [{ portionIds: [x, z] }, { portionIds: [y] }, { portionIds: [w] }],
      equal([shared], 1, 2),
    ),
  )
  const after = await state()
  expect(await totals()).toEqual([2200, 1701, 1900])
  expect((await plan()).bills.slice(1).map((b) => b.pieces![0]!.total)).toEqual([601, 600])
  expect(after.tasks).toHaveLength(5)
  expect(after.groups).toMatchObject([{ guests: 4, due: 5801 }])
  expect(after.tasks).toEqual(before.tasks)
  expect(after.stock).toEqual(before.stock)
})

it('B21 aggregates two checks without moving either discount or tax to the exempt order', async () => {
  const a = await start(),
    b = await other(a)
  await menuWith(['D12', 6000, 1000], ['D18', 3000, 500], ['T01', 1000, 0])
  const ids = []
  for (const code of ['D12', 'D18', 'T01']) ids.push(await item(a, code))
  await ok(send(await live(a), ...ids))
  await discount(a, 2000)
  const extra = await item(b, 'T01')
  await ok(send(await live(b), extra))
  const before = await state()
  expect(
    before.orders.find((o) => o.id === a.orderId)!.portions.map((p) => [p.discount, p.tax]),
  ).toEqual([
    [1200, 480],
    [600, 120],
    [200, 0],
  ])
  await ok(await command([a, b], empty(2), equal([...ids, extra], 0, 1)))
  expect(await totals()).toEqual([4800, 4800])
  await conserved(before)
})

it('B16 B18 B19 assigns by person or check, then applies a fixed amount before dividing the balance', async () => {
  const r = await start()
  const { sessionId, version } = (await state()).dining!.sessions[0]!
  await ok({
    ...base(),
    dayId: r.dayId,
    sessionId,
    version,
    kind: 'guests',
    action: 'correct',
    count: 4,
  })
  await menuWith(['D12', 3200], ['D18', 1600], ['A01', 1700], ['T01', 6000])
  const ids = []
  for (const code of ['D12', 'D18', 'A01', 'T01']) ids.push(await item(r, code))
  await ok(send(await live(r), ...ids))
  const bills = ids.slice(0, 3).map((id) => ({ portionIds: [id] }))
  const shared = ids[3]!
  const people: ShareRule = {
    method: 'people',
    portionIds: [shared],
    targets: [
      { bill: 0, value: 2, seats: ['A03:1', 'A03:2'] },
      { bill: 1, value: 1, seats: ['A03:3'] },
      { bill: 2, value: 1, seats: ['A03:4'] },
    ],
  }
  for (const seat of ['A03:5', 'A08:1', 'A03:01']) {
    const targets = people.targets.map((t, i) => (i === 2 ? { ...t, seats: [seat] } : t))
    await fail(await command([r], bills, { ...people, targets }), 'INVALID_SPLIT')
  }
  await ok(await command([r], bills, people))
  expect(await totals()).toEqual([6200, 3100, 3200])
  await ok(await command([r], bills, equal([shared], 0, 1, 2)))
  expect(await totals()).toEqual([5200, 3600, 3700])
  await ok(await command([r], empty(3), equal(ids, 0, 1, 2)))
  expect(await totals()).toEqual([4167, 4167, 4166])
  const remainder: ShareRule = {
    method: 'remainder',
    portionIds: ids,
    targets: [{ bill: 0, value: 5000 }, { bill: 1 }, { bill: 2 }, { bill: 3 }],
  }
  await ok(await command([r], empty(4), remainder))
  expect(await totals()).toEqual([5000, 2500, 2500, 2500])
  const before = await state()
  expect(before.dining!.sessions[0]!.guests).toBe(4)
  await fail(
    await command([r], empty(4), {
      ...remainder,
      targets: [{ bill: 0, value: 12501 }, ...remainder.targets.slice(1)],
    }),
    'INVALID_SPLIT',
  )
  await unchanged(before)
})

it('F01 F03 restores the original 016 plan on a failed share revision and serializes a competing allocation', async () => {
  const r = await start()
  const ids = await friedRice(r)
  const legacy = await command(
    [r],
    ids.map((id) => ({ portionIds: [id] })),
  )
  delete legacy.rules
  const receipt = await ok(legacy)
  // Old 016 documents do not contain either sharing field.
  sql(
    "UPDATE split_plans SET document=json_remove(document,'$.rules','$.bills[0].pieces','$.bills[1].pieces')",
  )
  await restart()
  expect(await ok(legacy)).toEqual(receipt)
  const before = await state()
  const bills = before.splits![0]!.bills.map((b) => ({ id: b.id, portionIds: [] }))
  const cmd = await command([r], bills, equal(ids, 0, 1))
  sql("CREATE TRIGGER fault BEFORE UPDATE ON split_orders BEGIN SELECT RAISE(ABORT,'fault'); END")
  await fail(cmd, 'INTERNAL')
  sql('DROP TRIGGER fault')
  await restart()
  await unchanged(before)
  const other = { ...(await command([r], empty(3), equal(ids, 0, 1, 2))), terminal: 'POS-02' }
  const results = await Promise.all([post(cmd), post(other)])
  expect(results.filter((r) => r.ok)).toHaveLength(1)
  expect(results.find((r) => !r.ok)).toMatchObject({ error: { code: 'VERSION_CONFLICT' } })
  await restart()
  expect(await totals()).toEqual(results[0]!.ok ? [1370, 1370] : [914, 913, 913])
  await conserved(before)
})

it('B18 divides selected dishes, the remaining amount or a cross-table balance without changing headcount', async () => {
  const a = await start(),
    b = await other(a)
  await menuWith(['D12', 4800], ['D18', 1200], ['T01', 4000], ['A01', 2500], ['A02', 8000])
  const ids = []
  for (const code of ['D12', 'D18', 'T01', 'A01']) ids.push(await item(a, code))
  await ok(send(await live(a), ...ids))
  const extra = await item(b, 'A02')
  await ok(send(await live(b), extra))
  const before = await state()
  const outside = { portionIds: ids.slice(2) }
  await ok(await command([a], [outside, ...empty(2)], equal(ids.slice(0, 2), 1, 2)))
  expect(await totals()).toEqual([6500, 3000, 3000])
  await ok(await command([a], [outside, ...empty(3)], equal(ids.slice(0, 2), 1, 2, 3)))
  expect(await totals()).toEqual([6500, 2000, 2000, 2000])
  await ok(
    await command([a], [{ portionIds: [ids[3]!] }, ...empty(4)], equal(ids.slice(0, 3), 1, 2, 3, 4)),
  )
  expect(await totals()).toEqual([2500, 2500, 2500, 2500, 2500])
  await ok(await command([a, b], empty(5), equal([...ids, extra], 0, 1, 2, 3, 4)))
  expect(await totals()).toEqual([4100, 4100, 4100, 4100, 4100])
  expect((await state()).dining!.sessions.map((t) => t.guests)).toEqual([2, 2])
  await conserved(before)
})

it('B18 selected scopes preserve unrelated shares and invalidate only the edited or cancelled rule', async () => {
  const r = await start()
  const [x, y] = await friedRice(r)
  const tea = await item(r, 'T01')
  await ok(send(await live(r), tea))
  await ok(await command([r], empty(2), equal([x, y], 0, 1), equal([tea], 0, 1)))
  const saved = await plan()
  const extra = await item(r, 'D12')
  await ok(send(await live(r), extra))
  expect(await plan()).toMatchObject({ confirmed: false, unassigned: [extra], rules: saved.rules! })
  await ok({
    ...base(),
    ...(await live(r)),
    kind: 'editPortion',
    portionId: x,
    choices: ['egg', 'fried'],
    seatNo: 1,
    reason: 'change',
  })
  const review = await plan()
  expect(review.rules).toEqual([saved.rules![1]!])
  expect(review.unassigned.toSorted()).toEqual([x, y, extra].sort())
  expect(await totals()).toEqual([125, 125])
  await fail(
    {
      ...base(),
      ...(await live(r)),
      kind: 'cash',
      checkId: (await state()).orders[0]!.check!.id,
      tendered: 9999,
    },
    'SPLIT_INCOMPLETE',
  )
  await ok({ ...base(), ...(await live(r)), kind: 'cancelPortion', portionId: tea, reason: 'cancel' })
  const after = await plan()
  expect(after.rules ?? []).toEqual([])
  expect(after.unassigned.toSorted()).toEqual([x, y, extra].sort())
  expect(await totals()).toEqual([0, 0])
})

it('B17 B22 B23 keeps one production task and one stock debit for every allocation method', async () => {
  const r = await start()
  await menuWith(['D12', 4800])
  const initial = await state()
  const id = await item(r, 'D12')
  await ok(send(await live(r), id))
  const before = await state()
  expect(before.stock.find((s) => s.code === 'D12')!.remaining).toBe(
    initial.stock.find((s) => s.code === 'D12')!.remaining - 1,
  )
  for (const [method, values, expected] of [
    ['selected', [1, 1, 1], [1600, 1600, 1600]],
    ['percent', [5000, 3000, 2000], [2400, 1440, 960]],
    ['weights', [2, 1, 1], [2400, 1200, 1200]],
    ['amounts', [2000, 1500, 1300], [2000, 1500, 1300]],
    ['single', [], [4800]],
    ['equal', [], [1200, 1200, 1200, 1200]],
  ] as const) {
    const targets = expected.map((_, bill) =>
      values.length ? { bill, value: values[bill]! } : { bill },
    )
    await ok(await command([r], empty(expected.length), { portionIds: [id], method, targets }))
    expect(await totals()).toEqual(expected)
    await conserved(before)
  }
  expect(before.tasks).toHaveLength(1)
  const stale = await command([r], empty(2), equal([id], 0, 1))
  await ok({
    ...base(),
    ...(await live(r)),
    kind: 'cash',
    checkId: before.orders[0]!.check!.id,
    tendered: 4800,
  })
  const paid = await state()
  await fail(stale, 'VERSION_CONFLICT')
  await fail(await command([r], empty(2), equal([id], 0, 1)), 'INVALID_SPLIT')
  await unchanged(paid)
})

it('B05 B20 tracks an explicit extra cent across refresh and weights use largest remainders', async () => {
  const r = await start()
  await menuWith(['T01', 250], ['A01', 1201], ['D18', 1001])
  const tea = await item(r, 'T01'),
    shared = await item(r, 'A01'),
    odd = await item(r, 'D18')
  await ok(send(await live(r), tea, shared, odd))
  const ratio: ShareRule = {
    method: 'weights',
    portionIds: [odd],
    targets: [
      { bill: 0, value: 2 },
      { bill: 1, value: 1 },
    ],
  }
  await ok(await command([r], empty(2), equal([tea], 0, 1), equal([shared], 0, 1), ratio))
  expect(await totals()).toEqual([1393, 1059])
  const bills = (await plan()).bills.map(({ id, portionIds }) => ({ id, portionIds }))
  const cmd = await command(
    [r],
    bills,
    equal([tea], 0, 1),
    { ...equal([shared], 0, 1), extras: [1] },
    ratio,
  )
  const receipt = await ok(cmd)
  await restart()
  expect(await ok(cmd)).toEqual(receipt)
  const saved = await plan()
  expect(saved.rules![1]!.extras).toEqual([1])
  for (const [id, cents] of [
    [tea, [125, 125]],
    [shared, [600, 601]],
    [odd, [667, 334]],
  ] as const)
    expect(saved.bills.map((b) => b.pieces!.find((p) => p.portionId === id)!.total)).toEqual(cents)
  await fail(
    { ...cmd, rules: [equal([tea], 0, 1), { ...equal([shared], 0, 1), extras: [0] }, ratio] },
    'COMMAND_MISMATCH',
  )
})

it('B07 rejects zero shares, duplicate or alien targets, over-allocation and repeated portions without state changes', async () => {
  const r = await start()
  await menuWith(['T01', 2])
  const id = await item(r, 'T01')
  await ok(send(await live(r), id))
  const before = await state()
  for (const rule of [
    equal([id], 0, 1, 2),
    equal([id], 0, 0),
    equal([id], 0, 3),
    equal([id, id], 0, 1),
    { ...equal([id], 0, 1), extras: [0] },
    {
      method: 'amounts',
      portionIds: [id],
      targets: [
        { bill: 0, value: 2 },
        { bill: 1, value: 1 },
      ],
    },
    {
      method: 'percent',
      portionIds: [id],
      targets: [
        { bill: 0, value: 5000 },
        { bill: 1, value: 5001 },
      ],
    },
    {
      method: 'people',
      portionIds: [id],
      targets: [
        { bill: 0, value: 1, seats: ['1'] },
        { bill: 1, value: 1, seats: ['1'] },
      ],
    },
  ] satisfies ShareRule[])
    await fail(await command([r], empty(3), rule), 'INVALID_SPLIT')
  await fail(
    await command([r], [{ portionIds: [id] }, { portionIds: [] }], equal([id], 0, 1)),
    'INVALID_SPLIT',
  )
  await fail(await command([r], empty(2), equal([id], 0, 1), equal([id], 0, 1)), 'INVALID_SPLIT')
  await fail(
    await command([r], empty(2), {
      method: 'amounts',
      portionIds: [id],
      targets: [
        { bill: 0, value: -1 },
        { bill: 1, value: 3 },
      ],
    }),
    'INVALID',
  )
  await unchanged(before)
})
