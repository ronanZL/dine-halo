import { expect, it } from 'vitest'
import { base, close, fail, ok, open, restart, seat, send, state, type Ref } from './harness.ts'
import { command, empty, equal, item, live, menuWith, other, totals } from './split-fixture.ts'

async function table(tableId = 'A03') {
  return (await state()).dining!.sessions.find((t) => t.tableId === tableId)!
}
async function visit(dayId: string, tableId: string, guests: number): Promise<Ref> {
  return { dayId, orderId: (await ok({ ...seat(dayId), tableId, guests })).entityId, version: 1 }
}
async function serve(r: Ref, ...codes: string[]) {
  const ids: string[] = []
  for (const code of codes) ids.push(await item(r, code, { seatNo: 1 }))
  await ok(send(await live(r), ...ids))
  return ids
}
async function separate(r: Ref, ids: string[]) {
  await ok(
    await command(
      [r],
      ids.map((id) => ({ portionIds: [id] })),
    ),
  )
}
async function current(r: Ref) {
  return (await state()).splits!.find((p) => p.orderIds.includes(r.orderId))!
}
async function cash(r: Ref, index = 0) {
  const p = await current(r),
    bill = p.bills[index]!
  return {
    ...base(),
    kind: 'payBills' as const,
    dayId: r.dayId,
    planId: p.id,
    quote: p.quote!,
    billIds: [bill.id],
    tendered: bill.total,
    reviewed: true,
  }
}
const targets = async () =>
  (await state()).dining!.sessions.map(({ sessionId, version, orderVersion }) => ({
    sessionId,
    version,
    orderVersion,
  }))
const merge = async (dayId: string) =>
  ok({ ...base(), dayId, kind: 'mergeTables', targets: await targets() })
const undo = async (dayId: string) =>
  ok({
    ...base(),
    dayId,
    kind: 'unmergeTables',
    targets: await targets(),
    groupId: (await state()).groups![0]!.id,
  })

it('T02 corrects three guests to four after just one diner orders and splits without counting twice', async () => {
  const dayId = (await ok(open())).entityId
  const r = await visit(dayId, 'A03', 3)
  const ids = await serve(r, 'D12')
  const { sessionId, version } = await table()
  const change = {
    ...base(),
    kind: 'guests' as const,
    action: 'correct' as const,
    sessionId,
    dayId,
    version,
    count: 4,
  }
  await ok(change)
  const audit = (await state()).audit.find((a) => a.commandId === change.commandId)!
  expect(audit).toMatchObject({ actor: 'Demo Lin', at: expect.any(String) })
  expect(JSON.parse(audit.detail)).toMatchObject({
    tableId: 'A03',
    before: { guests: 3 },
    after: { guests: 4 },
  })
  await fail({ ...change, ...base(), version: (await table()).version, count: 0 }, 'INVALID')
  await ok(await command([r], empty(2), equal(ids, 0, 1)))
  expect(await totals()).toEqual([748, 747])
  expect(await table()).toMatchObject({ guests: 4, present: 4 })
})

it('T08 keeps $10 on A03 and collects $17.50 at A06 after reuse, restart and tea', async () => {
  const a = await visit((await ok(open())).entityId, 'A03', 2)
  await menuWith(['D12', 1000], ['D18', 1500])
  const ids = await serve(a, 'D12', 'D18')
  await separate(a, ids)
  await ok(await cash(a))
  const first = await state()
  expect(first.settlements).toMatchObject([{ paid: 1000, bills: [{ lines: [{ tableId: 'A03' }] }] }])
  const move = {
    ...base(),
    kind: 'moveTable' as const,
    dayId: a.dayId,
    ...(await targets())[0]!,
    tableId: 'A06',
  }
  await ok(move)
  expect(await totals()).toEqual([1500])
  const newcomer = await visit(a.dayId, 'A03', 3)
  await restart()
  const [tea] = await serve(a, 'T01')
  await ok(await command([a], [{ id: (await current(a)).bills[0]!.id, portionIds: [ids[1]!, tea!] }]))
  await ok(await cash(a))
  const s = await state()
  expect(s.settlements).toContainEqual(first.settlements![0])
  expect(s.settlements!.find((p) => p.paid === 1750)!.bills[0]!.lines.map((l) => l.tableId)).toEqual([
    'A06',
    'A06',
  ])
  expect(s.orders.find((o) => o.id === newcomer.orderId)?.portions).toEqual([])
  expect(await table('A06')).toMatchObject({ guests: 2, paid: 2750 })
  expect(s.tasks).toHaveLength(3)
  const event = s.audit.find((t) => t.commandId === move.commandId)!
  expect(event).toMatchObject({ actor: 'Demo Lin', at: expect.any(String) })
  expect(JSON.parse(event.detail)).toMatchObject({ fromTableId: 'A03', toTableId: 'A06' })
})

it('T09 merges $50 with $20 already paid and $80 unpaid, then reallocates only $110', async () => {
  const a = await visit((await ok(open())).entityId, 'A03', 2),
    b = await other(a)
  await menuWith(['D12', 2000], ['D18', 3000], ['A01', 8000])
  const [locked, x] = await serve(a, 'D12', 'D18'),
    [y] = await serve(b, 'A01')
  await separate(a, [locked!, x!])
  await ok(await cash(a))
  const paid = (await state()).settlements
  await merge(a.dayId)
  expect((await state()).groups).toMatchObject([{ due: 11000, paid: 2000 }])
  await fail(await command([a, b], [{ portionIds: [locked!, x!, y!] }]), 'INVALID_SPLIT')
  await ok(await command([a, b], empty(2), equal([x!, y!], 0, 1)))
  expect(await totals()).toEqual([5500, 5500])
  expect((await state()).settlements).toEqual(paid)
  expect(paid).toMatchObject([{ paid: 2000, bills: [{ lines: [{ tableId: 'A03' }] }] }])
})

it('T10 preserves independent partial receipts through two merge and separation cycles', async () => {
  const a = await visit((await ok(open())).entityId, 'A03', 2),
    b = await other(a)
  for (const r of [a, b]) {
    await separate(r, await serve(r, 'D12', 'D18'))
    await ok(await cash(r))
  }
  const initial = await state()
  await merge(a.dayId)
  await undo(a.dayId)
  expect((await state()).groups).toEqual([])
  await merge(a.dayId)
  const groupId = (await table('A05')).groupId
  const source = (await state()).dining!.sessions.find(
    (t) => t.groupId === groupId && t.sourceTableId === 'A03',
  )!
  const [tea] = await serve({ ...a, orderId: source.orderId! }, 'T01')
  const sent = await state()
  await undo(a.dayId)
  const final = await state()
  expect(final.groups).toEqual([])
  expect(final.settlements).toEqual(initial.settlements)
  expect(final.tasks.filter((t) => t.portionId === tea)).toMatchObject([
    { orderId: a.orderId, tableId: 'A03', seatNo: 1 },
  ])
  expect(final.stock).toEqual(sent.stock)
  expect(final.tasks).toHaveLength(5)
  for (const id of ['A03', 'A05']) expect(await table(id)).toMatchObject({ guests: 2, paid: 1495 })
})

it('D03 resumes a four-person $125 visit for an $8 dessert on a new order', async () => {
  const a = await visit((await ok(open())).entityId, 'A03', 4)
  await menuWith(['D12', 12500], ['A01', 800])
  await separate(a, await serve(a, 'D12'))
  await ok(await cash(a))
  const { sessionId, version } = await table()
  const original = (await state()).orders[0]!
  const b = {
    ...a,
    orderId: (await ok({ ...base(), dayId: a.dayId, sessionId, version, kind: 'continueDining' }))
      .entityId,
  }
  expect(b.orderId).not.toBe(a.orderId)
  await separate(b, await serve(b, 'A01'))
  expect(await table()).toMatchObject({ paid: 12500, guests: 4, sessionId, settledAt: null })
  expect(await totals()).toEqual([800])
  await ok(await cash(b))
  expect(await table()).toMatchObject({
    paid: 13300,
    guests: 4,
    sessionId,
    settledAt: expect.any(String),
  })
  expect((await state()).orders.find((o) => o.id === a.orderId)).toEqual(original)
})

it('D04 keeps six guests, three present and a real cross-table receipt when a held dish moves', async () => {
  const dayId = (await ok(open())).entityId
  const a = await visit(dayId, 'A03', 3),
    b = await visit(dayId, 'A05', 3)
  const [x, aa] = await serve(a, 'D12', 'D18'),
    [y, bb] = await serve(b, 'D12', 'D18')
  await merge(dayId)
  await ok(await command([a, b], [{ portionIds: [x!, y!] }, { portionIds: [aa!, bb!] }]))
  await ok(await cash(a))
  const receipt = (await state()).settlements
  const portionId = await item(b, 'T01', { seatNo: 1 })
  await ok({ ...base(), ...(await live(b)), kind: 'holdPortion', portionId })
  const { sessionId, version, groupId } = await table('A05')
  await ok({ ...base(), dayId, sessionId, version, kind: 'guests', action: 'leave', count: 3 })
  await ok({
    ...base(),
    dayId,
    groupId: groupId!,
    targets: await targets(),
    kind: 'vacateTable',
    tableId: 'A05',
    toTableId: 'A03',
    portionIds: [portionId],
  })
  await ok({ ...base(), dayId, kind: 'clearVacancy', vacancyId: (await state()).vacancies![0]!.id })
  const newcomer = await visit(dayId, 'A05', 2)
  await ok({ ...base(), ...(await live(b)), kind: 'firePortion', portionId })
  const after = await state()
  expect(after.groups).toMatchObject([{ tableIds: ['A03'], guests: 6, present: 3, paid: 2990 }])
  expect(after.orders.find((o) => o.id === newcomer.orderId)?.portions).toEqual([])
  expect(after.tasks.find((t) => t.portionId === portionId)).toMatchObject({
    tableId: 'A03',
    orderId: b.orderId,
    seatNo: 1,
  })
  expect(after.settlements).toEqual(receipt)
})

it('B03 merges the two unpaid bills of a three-bill order without accepting its paid bill ID', async () => {
  const a = await visit((await ok(open())).entityId, 'A03', 2)
  const ids = await serve(a, 'D12', 'D18', 'T01')
  await separate(a, ids)
  const [locked, keep] = (await current(a)).bills
  await ok(await cash(a))
  const paid = (await state()).settlements
  const merged = { id: keep!.id, portionIds: ids.slice(1) }
  await ok(await command([a], [merged]))
  expect(await totals()).toEqual([1845])
  await fail(await command([a], [{ ...merged, id: locked!.id }]), 'INVALID_SPLIT')
  await fail(await command([a], [{ ...merged, portionIds: ids }]), 'INVALID_SPLIT')
  expect((await state()).settlements).toEqual(paid)
})

for (const payFirst of [true, false])
  it('B11 F01 $205 common payment and unlink serialize, payment first=' + payFirst, async () => {
    const dayId = (await ok(open())).entityId
    const a = await visit(dayId, 'A03', 2),
      b = await visit(dayId, 'A08', 2)
    await menuWith(['D12', 12500], ['D18', 8000])
    const ids = [...(await serve(a, 'D12')), ...(await serve(b, 'D18'))]
    const join = async () => ok(await command([a, b], [{ portionIds: ids }]))
    await join()
    const stale = await cash(a)
    const reset = {
      ...base(),
      kind: 'resetSplit' as const,
      terminal: 'POS-02',
      dayId,
      targets: (await command([a, b], [])).targets,
    }
    if (payFirst) {
      await ok(stale)
      await fail(reset, 'VERSION_CONFLICT')
    } else {
      await ok(reset)
      await fail(stale, 'VERSION_CONFLICT')
      const before = await state()
      expect(before.orders.map((o) => o.check!.due).sort((x, y) => x - y)).toEqual([8000, 12500])
      expect(before.settlements).toEqual([])
      await join()
      await ok(await cash(a))
    }
    const paid = await state()
    expect(paid.groups).toEqual([])
    expect(paid.settlements).toMatchObject([{ paid: 20500 }])
    expect(paid.settlements![0]!.bills[0]!.lines.map((l) => l.portionId).sort()).toEqual(ids.sort())
    expect(paid.dining!.sessions.filter((t) => t.settledAt)).toHaveLength(2)
    await ok({
      ...close(dayId),
      revision: paid.closing!.revision,
      clear: paid.dining!.sessions.map(({ sessionId, version }) => ({ sessionId, version })),
    })
    expect((await state()).days[0]!.report).toMatchObject({
      net: 20500,
      orders: 2,
      metrics: { checks: 1, payments: 1 },
    })
  })
