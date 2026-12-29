import { expect, it } from 'vitest'
import { demoManager, type State } from '@dinehalo/contracts'
import {
  add,
  base,
  close,
  fail,
  ok,
  open,
  restart,
  seat,
  send,
  sql,
  start,
  state,
  type Ref,
} from './harness.ts'
import { command, empty, equal, friedRice, item, live, menuWith, other, plan } from './split-fixture.ts'

const auth = { approvedBy: demoManager, reason: 'D08' } as const
async function preview(dayId: string) {
  const s = await state()
  const clear = s
    .dining!.sessions.filter((t) => t.settledAt)
    .map(({ sessionId, version }) => ({ sessionId, version }))
  const vacancies = s.vacancies!.map((v) => v.id)
  return {
    ...close(dayId),
    revision: s.closing!.revision,
    ...(clear.length ? { clear } : {}),
    ...(vacancies.length ? { vacancies } : {}),
  }
}
async function untouched(before: State) {
  const after = await state()
  for (const key of [
    'days',
    'orders',
    'dining',
    'groups',
    'vacancies',
    'tasks',
    'splits',
    'settlements',
  ] as const)
    expect(after[key]).toEqual(before[key])
}
async function settle(r: Ref) {
  const id = (await ok(add(r))).portionId!
  const checkId = (await ok(send({ ...r, version: r.version + 1 }, id))).checkId!
  return ok({ ...base(), ...r, version: r.version + 2, kind: 'cash', checkId, tendered: 1300 })
}
async function pay(dayId: string, ...indices: number[]) {
  const p = await plan()
  const bills = indices.map((i) => p.bills[i]!)
  return ok({
    ...base(),
    dayId,
    kind: 'payBills',
    planId: p.id,
    quote: p.quote!,
    billIds: bills.map((b) => b.id),
    tendered: bills.reduce((n, b) => n + b.total, 0),
  })
}

it('D07 rejects unserved, held, unpaid, unfinished and cross-table orders until settlement', async () => {
  const a = await start()
  const blocked = async () => {
    const before = await state()
    await fail(await preview(a.dayId), 'UNFINISHED')
    await untouched(before)
  }
  const x = (await ok(add(a))).portionId!
  await blocked()
  await ok({ ...base(), ...(await live(a)), kind: 'holdPortion', portionId: x })
  await blocked()
  await ok({ ...base(), ...(await live(a)), kind: 'firePortion', portionId: x })
  await blocked()
  await ok({ ...(await command([a], [])), confirm: false })
  await blocked()
  const b = await other(a)
  const y = (await ok(add(b))).portionId!
  await ok(send(await live(b), y))
  await ok(await command([a, b], [{ portionIds: [x, y] }]))
  await blocked()
  await pay(a.dayId, 0)
  expect((await state()).tasks).toHaveLength(2)
  await ok(await preview(a.dayId))
  expect((await state()).days[0]!.report).toMatchObject({ orders: 2, net: 2590 })
})

it.each(['emptyVoids', 'unsentVoids', 'sentVoids'])(
  'D08 records only %s for its cancellation path',
  async (kind) => {
    const r = await start()
    if (kind === 'emptyVoids') await ok({ ...base(), ...r, kind: 'cancelEmpty' })
    else {
      const sent = kind === 'sentVoids'
      const portionId = (await ok(add(r))).portionId!
      if (sent) await ok(send(await live(r), portionId))
      await ok({
        ...base(),
        ...(await live(r)),
        kind: 'cancelPortion',
        portionId,
        ...(sent ? auth : {}),
      })
      if (sent) {
        const cmd = { ...base(), ...(await live(r)), kind: 'cancelSent' as const, reason: 'test' }
        await fail(cmd, 'APPROVAL_REQUIRED')
        await ok({ ...cmd, ...base(), ...auth })
      } else await ok({ ...base(), ...(await live(r)), kind: 'cancelDraft' })
    }
    await ok(await preview(r.dayId))
    expect((await state()).days[0]!.report).toMatchObject({
      net: 0,
      orders: 0,
      metrics: { emptyVoids: 0, unsentVoids: 0, sentVoids: 0, [kind]: 1, cancelled: 1, payments: 0 },
    })
  },
)

it('D08 freezes $60 received and $40 returned without adding a zero receipt', async () => {
  const r = await start()
  await menuWith(['D12', 6000], ['D18', 4000])
  const x = await item(r, 'D12'),
    y = await item(r, 'D18')
  await ok(send(await live(r), x, y))
  await ok(await command([r], [{ portionIds: [x] }, { portionIds: [y] }]))
  await pay(r.dayId, 0)
  await ok({ ...base(), ...(await live(r)), kind: 'cancelPortion', portionId: y, ...auth })
  const s = await state()
  expect(s.dining!.sessions).toMatchObject([{ paid: 6000, settledAt: expect.any(String) }])
  expect(s.settlements).toMatchObject([{ paid: 6000 }])
  await ok(await preview(r.dayId))
  expect((await state()).days[0]!.report).toMatchObject({
    net: 6000,
    orders: 1,
    metrics: { cancelled: 0, payments: 1, returns: 1, returnAmount: 4000 },
  })
})

it('D10 F09 rolls back batch clearance after the first release and after the snapshot is written', async () => {
  const a = await start(),
    b = await other(a)
  await settle(a)
  await settle(b)
  const extra = await ok({ ...seat(a.dayId), tableId: 'A06' })
  await fail(await preview(a.dayId), 'UNFINISHED')
  await ok({ ...base(), dayId: a.dayId, kind: 'cancelEmpty', orderId: extra.entityId, version: 1 })
  const cmd = await preview(a.dayId)
  expect(cmd.clear).toHaveLength(2)
  const before = await state()
  await fail({ ...cmd, ...base(), clear: cmd.clear!.slice(1) }, 'UNFINISHED')
  await untouched(before)
  for (const condition of [
    "BEFORE UPDATE OF released ON assignments WHEN EXISTS(SELECT 1 FROM assignments WHERE released IS NOT NULL AND table_id IN ('A03','A05'))",
    'BEFORE UPDATE ON commands WHEN EXISTS(SELECT 1 FROM days WHERE report IS NOT NULL)',
  ]) {
    sql('CREATE TRIGGER fault ' + condition + " BEGIN SELECT RAISE(ABORT,'fail'); END")
    await fail(cmd, 'INTERNAL')
    sql('DROP TRIGGER fault')
    await restart()
    await untouched(before)
    const attempts = (await state()).audit.filter((a) => a.commandId === cmd.commandId)
    expect(attempts.length).toBeGreaterThan(0)
    expect(attempts.every((a) => a.outcome === 'failure')).toBe(true)
  }
  const result = await ok(cmd)
  await restart()
  expect(await ok(cmd)).toEqual(result)
  await fail({ ...cmd, clear: cmd.clear!.slice(1) }, 'COMMAND_MISMATCH')
  const after = await state()
  expect(after.dining!.sessions).toEqual([])
  expect(after.days[0]!.report).toMatchObject({ orders: 2, net: 2590 })
  expect(
    after.audit.filter((a) => a.commandId === cmd.commandId && a.outcome === 'success'),
  ).toHaveLength(1)
})

it('D10 checks the carry list before releasing a grouped visit and a vacated position together', async () => {
  const a = await start(),
    b = await other(a)
  const dayId = a.dayId
  const targets = async () =>
    (await state()).dining!.sessions.map(({ sessionId, version, orderVersion }) => ({
      sessionId,
      version,
      orderVersion,
    }))
  await ok({ ...base(), kind: 'mergeTables', dayId, targets: await targets() })
  await ok({
    ...base(),
    kind: 'vacateTable',
    dayId,
    groupId: (await state()).groups![0]!.id,
    tableId: 'A05',
    toTableId: 'A03',
    portionIds: [],
    targets: await targets(),
  })
  await settle(await live(a))
  await settle(await live(b))
  const bag = await ok({
    ...base(),
    dayId,
    kind: 'quick',
    mode: 'toGo',
    code: 'T01',
    revision: 1,
    choices: [],
  })
  const ref = { dayId, orderId: bag.entityId, version: 1 }
  const sent = await ok(send(ref, bag.portionId!))
  await ok({ ...base(), ...ref, version: 2, kind: 'cash', checkId: sent.checkId!, tendered: 250 })
  const before = await state(),
    cmd = await preview(dayId)
  expect(cmd.vacancies).toHaveLength(1)
  expect(cmd.clear).toHaveLength(2)
  await fail(cmd, 'PICKUP_REVIEW')
  await untouched(before)
  await ok({ ...cmd, ...base(), carry: [bag.entityId] })
  await restart()
  const sealed = await state()
  expect(sealed.vacancies).toEqual([])
  expect(sealed.dining!.sessions).toEqual([])
  expect(sealed.days[0]!.report).toMatchObject({
    net: 2840,
    orders: 3,
    metrics: { guests: 4, payments: 3 },
  })
  expect(sealed.orders.find((o) => o.id === bag.entityId)!.collection!.collected).toBeNull()
})

it('F09 rejects a stale preview even when a new order was both opened and cancelled', async () => {
  const a = await start()
  await settle(a)
  const stale = await preview(a.dayId)
  const b = await other(a)
  await ok({ ...base(), ...b, kind: 'cancelEmpty' })
  const current = await preview(a.dayId)
  expect(current.clear).toEqual(stale.clear)
  expect(current.revision).not.toEqual(stale.revision)
  const before = await state()
  await fail(stale, 'VERSION_CONFLICT')
  await untouched(before)
  await ok(current)
})

it('D13 freezes moves, handoffs, allocations and receipts across a same-date reopen and policy change', async () => {
  const r = await start()
  const ids = await friedRice(r)
  const target = async () => {
    const { sessionId, version, orderVersion } = (await state()).dining!.sessions[0]!
    return { sessionId, version, orderVersion }
  }
  await ok({ ...base(), dayId: r.dayId, kind: 'moveTable', ...(await target()), tableId: 'A06' })
  await ok({
    ...base(),
    dayId: r.dayId,
    kind: 'handoff',
    targets: [await target()],
    policyVersion: 1,
    server: demoManager,
  })
  await ok(await command([r], empty(2), equal(ids, 0, 1)))
  const receipt = await pay(r.dayId, 0, 1)
  const cmd = await preview(r.dayId)
  const done = await ok(cmd)
  const closed = await state()
  const old = closed.days[0]!
  const metrics = old.report!.metrics!
  expect(metrics).toMatchObject({
    moves: 1,
    payments: 1,
    checks: 2,
    orderIds: [r.orderId],
    paymentIds: [receipt.paymentId],
  })
  for (const kind of ['moveTable', 'handoff'])
    expect(metrics.events.find((e) => e.kind === kind)).toMatchObject({
      actor: 'Demo Lin',
      terminal: 'POS-01',
      at: expect.any(String),
    })
  const dayId = (await ok(open())).entityId
  expect(dayId).not.toBe(r.dayId)
  await ok({ ...base(), kind: 'splitMode', mode: 'seat', previous: 'table' })
  await ok(seat(dayId))
  await restart()
  expect(await ok(cmd)).toEqual(done)
  await fail(add(await live(r)), 'DAY_CLOSED')
  const now = await state()
  expect(now.days[0]!.date).toBe(old.date)
  expect(now.days.find((d) => d.id === r.dayId)).toEqual(old)
  expect(now.settlements).toEqual(closed.settlements)
  expect(now.orders.find((o) => o.id === r.orderId)).toEqual(closed.orders[0])
})
