import { expect, it, vi } from 'vitest'
import { localMinute, resolveMinute } from '@dinehalo/domain-primitives'
import { demoManager, type State, type Command } from '@dinehalo/contracts'
import { initialize } from '../src/platform/database.ts'
import { execute } from '../src/platform/commands.ts'
import { snapshot } from '../src/queries.ts'
import {
  app,
  file,
  autoClear,
  base,
  close,
  fail,
  ok,
  post,
  restart,
  seat,
  send,
  sql,
  start,
  state,
  type Ref,
} from './harness.ts'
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

const auth = { approvedBy: demoManager, reason: 'Q7' } as const
async function pay(r: Ref, ...indices: number[]) {
  const p = await plan(),
    bills = indices.map((i) => p.bills[i]!)
  return {
    ...base(),
    dayId: r.dayId,
    kind: 'payBills' as const,
    planId: p.id,
    quote: p.quote!,
    billIds: bills.map((b) => b.id),
    tendered: bills.reduce((sum, b) => sum + b.total, 0),
  }
}
async function sample() {
  const r = await start()
  await menuWith(['D12', 3300], ['D18', 3100], ['T01', 2900], ['A01', 3200])
  const ids = []
  for (const code of ['D12', 'D18', 'T01', 'A01']) ids.push(await item(r, code))
  await ok(send(await live(r), ...ids))
  await ok(
    await command(
      [r],
      ids.map((id, i) => ({ name: 'ABCD'[i]!, portionIds: [id] })),
    ),
  )
  return { r, ids }
}
async function unchanged(before: State) {
  const after = await state()
  for (const k of [
    'settlements',
    'splits',
    'orders',
    'stock',
    'dining',
    'groups',
    'tickets',
    'tasks',
  ] as const)
    expect(after[k]).toEqual(before[k])
}
async function clearAll(r: Ref) {
  const targets = (await state()).dining!.sessions.map(({ version, sessionId }) => ({
    sessionId,
    version,
  }))
  await ok({ ...base(), dayId: r.dayId, kind: 'clearTables', targets })
}
const targets = async () =>
  (await state()).dining!.sessions.map(({ sessionId, version, orderVersion }) => ({
    sessionId,
    version,
    orderVersion,
  }))

async function fivePortions() {
  const a = await start(),
    b = await other(a)
  await menuWith(['D12', 1000], ['D18', 1100], ['T01', 1200], ['A01', 1300], ['C12', 1201])
  const x = await item(a, 'D12', { seatNo: 1 }),
    y = await item(a, 'D18', { seatNo: 2 })
  const z = await item(b, 'T01', { seatNo: 1 }),
    w = await item(b, 'A01', { seatNo: 2 })
  await ok(send(await live(a), x, y))
  await ok(send(await live(b), z, w))
  await ok({ ...base(), dayId: a.dayId, kind: 'mergeTables', targets: await targets() })
  const shared = await item(a, 'C12', { choices: ['egg', 'white'], shared: true })
  await ok(send(await live(a), shared))
  await ok({ ...base(), ...(await live(a)), kind: 'resolveShared', portionId: shared })
  await ok(
    await command(
      [a, b],
      [{ portionIds: [x, z] }, { portionIds: [y] }, { portionIds: [w] }],
      equal([shared], 1, 2),
    ),
  )
  const cmd = { ...(await pay(a, 0)), tendered: 2500, reviewed: true }
  expect((await ok(cmd)).change).toBe(300)
  await restart()
  const first = await state()
  expect(first.groups).toMatchObject([{ paid: 2200, due: 3601, guests: 4 }])
  await fail(
    {
      ...base(),
      dayId: a.dayId,
      kind: 'unmergeTables',
      groupId: first.groups![0]!.id,
      targets: await targets(),
    },
    'GROUP_BLOCKED',
  )
  await fail(close(a.dayId), 'UNFINISHED')
  await fail({ ...cmd, ...base() }, 'VERSION_CONFLICT')
  expect((await ok({ ...(await pay(a, 0)), tendered: 2000 })).change).toBe(299)
  expect((await ok({ ...(await pay(b, 0)), reviewed: true })).change).toBe(0)
  const paid = await state()
  expect(paid.groups).toMatchObject([{ paid: 5801, due: 0, settledAt: expect.any(String) }])
  expect(paid.tasks).toHaveLength(5)
  expect(paid.settlements).toHaveLength(3)
  expect(paid.settlements!.reduce((n, p) => n + p.tendered, 0)).toBe(6400)
  expect(paid.settlements!.reduce((n, p) => n + p.change, 0)).toBe(599)
  await clearAll(a)
  return a
}

it('E03 E04 T12 freezes the cross-table payment and closes the five-portion group exactly once', async () => {
  const a = await fivePortions()
  await ok(close(a.dayId))
  const snapshot = await state()
  const report = snapshot.days[0]!.report!
  expect(report).toMatchObject({
    orders: 2,
    net: 5801,
    tendered: 6400,
    change: 599,
    metrics: {
      guests: 4,
      sessions: 1,
      payments: 3,
      checks: 3,
      diningSales: 5801,
      perGuest: 1450,
      merges: 1,
      joins: 1,
      splits: 1,
    },
  })
  expect(report.metrics!.paymentIds.slice().sort()).toEqual(
    snapshot.settlements!.map((s) => s.id).sort(),
  )
  expect(report.metrics!.orderIds.slice().sort()).toEqual(snapshot.orders.map((o) => o.id).sort())
  expect(report.metrics!.events).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        kind: 'mergeTables',
        detail: expect.stringMatching(/A03.*A05|A05.*A03/),
      }),
      expect.objectContaining({ kind: 'clearTables', terminal: 'POS-01', actor: 'Demo Lin' }),
    ]),
  )
})

it('C05 counts the counter and pickup receipts without adding diners or charging at collection', async () => {
  const zone = 'America/New_York'
  const hour = Number(localMinute(new Date(), zone).slice(11, 13))
  sql('UPDATE stores SET cutoff=' + ((hour + 12) % 24))
  const { dayId } = await fivePortions()
  await menuWith(['T01', 500], ['A01', 800])
  let pending = ''
  for (const code of ['T01', 'A01']) {
    const offer = (await state()).menu.find((o) => o.code === code)!
    const pickup = code === 'A01'
    const first = await ok({
      ...base(),
      dayId,
      kind: 'quick',
      mode: pickup ? 'toGo' : 'eatIn',
      code,
      choices: [],
      revision: offer.revision,
      ...(offer.basis ? { basis: offer.basis } : {}),
      ...(pickup
        ? {
            reservation: {
              source: 'counter' as const,
              name: 'Demo',
              due: localMinute(new Date(Date.now() + 900000), zone),
            },
          }
        : {}),
    })
    const r = { dayId, orderId: first.entityId, version: 1 }
    const sent = await ok(send(r, first.portionId!))
    await ok({
      ...base(),
      ...r,
      version: 2,
      kind: 'cash',
      checkId: sent.checkId!,
      tendered: pickup ? 800 : 500,
    })
    if (pickup) pending = first.entityId
  }
  // Switch from HTTP to the command handler so the simulated clock runs in
  // the same thread as Store Core, without changing the machine clock.
  const opened = (await state()).days[0]!
  const tomorrow = localMinute(new Date(Date.now() + 25 * 3600000), zone).slice(0, 10)
  await app.close()
  const db = await initialize(file)
  const view = () => db.transaction().execute((tx) => snapshot(tx, 'relaxed'))
  const run = async (c: Command) =>
    expect(await execute(db, c, crypto.randomUUID(), 'relaxed')).toMatchObject({ ok: true })
  try {
    vi.setSystemTime(resolveMinute(tomorrow + 'T00:01', zone)!)
    await run({ ...close(dayId), carry: [pending] })
    const closed = (await view()).days[0]!
    expect(closed.date).toBe(opened.date)
    expect(localMinute(new Date(closed.closed!), zone).slice(0, 10)).toBe(tomorrow)
    const report = closed.report!
    expect(report).toMatchObject({
      orders: 4,
      net: 7101,
      byService: { eatIn: 500, pickup: 800, table: 5801 },
      metrics: { guests: 4, sessions: 1, checks: 5, payments: 5, diningSales: 5801, perGuest: 1450 },
    })
    expect(new Set(report.metrics!.paymentIds).size).toBe(5)
    await run({ ...base(), kind: 'openDay' })
    await run({ ...base(), dayId, orderId: pending, kind: 'pickup', version: 3, step: 'ready' })
    await run({ ...base(), dayId, orderId: pending, kind: 'pickup', version: 4, step: 'collect' })
    expect((await view()).days.find((d) => d.id === dayId)!.report).toEqual(report)
  } finally {
    vi.useRealTimers()
    await db.destroy()
  }
})

it('B23 preserves the first discounted share and reassigns only the remaining frozen components', async () => {
  const r = await start()
  await menuWith(['C12', 1295, 825])
  const ids = await friedRice(r)
  await discount(r, 200)
  await ok(await command([r], empty(3), equal(ids, 0, 1, 2)))
  const first = (await plan()).bills[0]!
  await ok(await pay(r, 0))
  const paid = await state()
  expect(paid.settlements).toMatchObject([{ paid: 917 }])
  expect(paid.orders[0]!.check!.due).toBe(1833)
  await fail(await command([r], [{ id: first.id, portionIds: [...ids] }]), 'INVALID_SPLIT')
  await ok(await command([r], empty(2), equal(ids, 0, 1)))
  expect(await totals()).toEqual([917, 916])
  expect((await state()).settlements).toEqual(paid.settlements)
  await ok(await pay(r, 0, 1))
  await clearAll(r)
  await ok(close(r.dayId))
  expect((await state()).days[0]!.report).toMatchObject({ net: 2750 })
})

it('T08 C08 C12 C13 keeps paid history on the old table across handoff, transfer and reuse', async () => {
  const { r, ids } = await sample()
  const cmd = await pay(r, 0)
  const result = await ok(cmd)
  const paid = await state()
  const note = {
    ...base(),
    kind: 'notePaid' as const,
    dayId: r.dayId,
    portionId: ids[0]!,
    note: 'Guest confirmed',
    actor: 'Demo Wu' as const,
  }
  expect(await ok(note)).toEqual(await ok(note))
  await unchanged(paid)
  await restart()
  expect((await state()).paidNotes).toMatchObject([
    { note: note.note, actor: note.actor, portionId: ids[0], at: expect.any(String) },
  ])
  const beforeHandoff = await pay(r, 0)
  await ok({
    ...base(),
    kind: 'handoff',
    dayId: r.dayId,
    targets: await targets(),
    policyVersion: 1,
    server: demoManager,
  })
  await fail(beforeHandoff, 'VERSION_CONFLICT')
  await ok({ ...base(), kind: 'moveTable', dayId: r.dayId, ...(await targets())[0]!, tableId: 'A06' })
  await ok(seat(r.dayId))
  await restart()
  expect(await ok(cmd)).toEqual(result)
  expect((await state()).dining!.sessions.find((t) => t.tableId === 'A06')).toMatchObject({
    guests: 2,
    present: 2,
    paid: 3300,
  })
  expect((await state()).paidNotes).toMatchObject([{ portionId: ids[0], note: note.note }])
  const current = await live(r)
  await fail({ ...base(), ...current, kind: 'cancelSent', ...auth }, 'PAID_LOCK')
  await fail(
    { ...base(), ...current, kind: 'cash', checkId: paid.orders[0]!.check!.id, tendered: 9200 },
    'PAID_LOCK',
  )
  await fail({ ...base(), ...current, kind: 'cancelPortion', portionId: ids[0]!, ...auth }, 'PAID_LOCK')
  await ok(await pay(r, 0, 1, 2))
  const final = await state()
  expect(final.settlements!.find((p) => p.paid === 3300)).toEqual(paid.settlements![0])
  expect(final.settlements!.find((p) => p.paid === 9200)!.bills[0]!.lines[0]).toMatchObject({
    origin: 'A03',
    tableId: 'A06',
  })
  expect(final.dining!.sessions.find((t) => t.tableId === 'A03')!.paid).toBe(0)
})

it('C14 C21 a held item blocks unassigned, shared and last-bill payments but allows independent cash', async () => {
  const r = await start()
  const ids = await friedRice(r)
  await ok(
    await command(
      [r],
      ids.map((id) => ({ portionIds: [id] })),
    ),
  )
  const portionId = await item(r, 'T01')
  await ok({ ...base(), ...(await live(r)), kind: 'holdPortion', portionId })
  const first = await plan()
  const assign = async (...indices: number[]) =>
    ok({
      ...base(),
      kind: 'assignPending',
      dayId: r.dayId,
      portionId,
      planId: first.id,
      quote: (await plan()).quote!,
      billIds: indices.map((i) => first.bills[i]!.id),
    })
  await fail(await pay(r, 0), 'UNSENT')
  await assign(1)
  const stale = await pay(r, 0)
  await assign(0, 1)
  await fail(stale, 'VERSION_CONFLICT')
  await fail(await pay(r, 0), 'UNSENT')
  await assign(1)
  await ok(await pay(r, 0))
  await fail(await pay(r, 0), 'UNSENT')
  expect((await state()).settlements).toMatchObject([{ paid: 1295 }])
})

it('C14 sends a pending portion to the designated bill and requires reconfirmation', async () => {
  const r = await start()
  const ids = await friedRice(r)
  await ok(
    await command(
      [r],
      ids.map((id) => ({ portionIds: [id] })),
    ),
  )
  const tea = await item(r, 'T01')
  const initial = await plan(),
    owner = initial.bills[1]!
  const assign = {
    ...base(),
    kind: 'assignPending' as const,
    dayId: r.dayId,
    portionId: tea,
    planId: initial.id,
    quote: initial.quote!,
    billIds: [owner.id],
  }
  const receipt = await ok(assign)
  await restart()
  expect(await ok(assign)).toEqual(receipt)
  expect((await plan()).pending).toEqual([{ portionId: tea, billIds: [owner.id] }])
  await ok(send(await live(r), tea))
  const after = await plan()
  expect(after).toMatchObject({ confirmed: false, unassigned: [], pending: [] })
  expect(after.bills[1]).toMatchObject({
    id: owner.id,
    total: 1695,
    portionIds: expect.arrayContaining([ids[1], tea]),
  })
  expect(after.bills[0]).toEqual(initial.bills[0])
  await fail(await pay(r, 1), 'SPLIT_INCOMPLETE')
  await ok(
    await command(
      [r],
      after.bills.map(({ id, portionIds }) => ({ id, portionIds })),
    ),
  )
  await ok(await pay(r, 1))
  expect((await state()).settlements).toMatchObject([{ paid: 1695 }])
})

it('F03 restores open checks after automatic final clearance aborts', async () => {
  await autoClear()
  const { r } = await sample()
  const cmd = await pay(r, 0, 1, 2, 3)
  const before = await state()
  sql(
    "CREATE TRIGGER fault BEFORE UPDATE OF released ON assignments BEGIN SELECT RAISE(ABORT,'fault'); END",
  )
  await fail(cmd, 'INTERNAL')
  sql('DROP TRIGGER fault')
  await restart()
  await unchanged(before)
  await ok(cmd)
  expect((await state()).dining!.sessions).toEqual([])
})
it('B23 refunds no paid share when two diners take the unpaid duck balance and D retains the tea', async () => {
  const r = await start()
  await menuWith(['D12', 4800], ['T01', 200])
  const duck = await item(r, 'D12'),
    tea = await item(r, 'T01')
  await ok(send(await live(r), duck, tea))
  await ok(await command([r], [...empty(3), { portionIds: [tea] }], equal([duck], 0, 1, 2, 3)))
  await ok(await pay(r, 0))
  const paid = await state()
  expect(paid.orders[0]!.portions.find((p) => p.id === duck)!.paid).toBe(1200)
  const bills = (await plan()).bills.map(({ id, portionIds }) => ({ id, portionIds }))
  await ok(await command([r], bills, equal([duck], 0, 1)))
  expect(await totals()).toEqual([1800, 1800, 200])
  await restart()
  expect((await state()).settlements).toEqual(paid.settlements)
  expect((await state()).tasks).toEqual(paid.tasks)
})

it('F01 racing a reallocation against the first payment commits only one of the two operations', async () => {
  const { r, ids } = await sample()
  const stale = await pay(r, 0)
  const edit = await command([r], empty(2), equal(ids, 0, 1))
  await ok(edit)
  await fail(stale, 'VERSION_CONFLICT')
  const second = await command([r], empty(3), equal(ids, 0, 1, 2))
  await ok(await pay(r, 0))
  await fail(second, 'VERSION_CONFLICT')
  expect(await totals()).toEqual([6250])
  expect((await state()).settlements).toMatchObject([{ paid: 6250 }])
})

it('D11 ignores drafts, replays, renames and reconfirmed shared portions when counting splits and joins', async () => {
  const r = await start()
  const [a, b] = await friedRice(r)
  const side = await item(r, 'T01')
  await ok(send(await live(r), side))
  const split = () => command([r], [{ portionIds: [a] }, { portionIds: [b] }], equal([side], 0, 1))
  await ok({ ...(await split()), confirm: false })
  const first = await split()
  await ok(first)
  await ok(first)
  const again = await split()
  again.bills[0]!.name = 'Demo'
  await ok(again)
  await ok(await command([r], [{ portionIds: [a, b, side] }]))
  await ok(await pay(r, 0))
  await clearAll(r)
  await ok(close(r.dayId))
  expect((await state()).days[0]!.report!.metrics).toMatchObject({
    splits: 1,
    joins: 1,
    checks: 1,
    payments: 1,
  })
})

it('D11 reconciles two merged orders, four bills and three collections without counting guests twice', async () => {
  const a = await start(),
    b = await other(a)
  for (const { sessionId, version } of await targets())
    await ok({
      ...base(),
      dayId: a.dayId,
      kind: 'guests',
      sessionId,
      version,
      action: 'correct',
      count: 3,
    })
  await menuWith(['D12', 5000], ['D18', 5500], ['T01', 4000], ['A01', 6000])
  const x = await item(a, 'D12'),
    y = await item(a, 'D18'),
    z = await item(b, 'T01'),
    w = await item(b, 'A01')
  await ok(send(await live(a), x, y))
  await ok(send(await live(b), z, w))
  await ok({ ...base(), dayId: a.dayId, kind: 'mergeTables', targets: await targets() })
  await ok(
    await command(
      [a, b],
      [x, y, z, w].map((id) => ({ portionIds: [id] })),
    ),
  )
  await ok({ ...(await pay(a, 0, 1)), tendered: 11000 })
  await ok(await pay(b, 0))
  await ok(await pay(b, 0))
  const paid = await state()
  expect(paid.groups).toMatchObject([{ guests: 6, due: 0, paid: 20500 }])
  expect(paid.settlements).toHaveLength(3)
  expect(paid.settlements!.flatMap((s) => s.bills)).toHaveLength(4)
  await clearAll(a)
  await ok(close(a.dayId))
  expect((await state()).days[0]!.report).toMatchObject({
    orders: 2,
    tendered: 21000,
    change: 500,
    net: 20500,
    metrics: {
      opens: 2,
      merges: 1,
      sessions: 1,
      guests: 6,
      unknownGuests: 0,
      payments: 3,
      checks: 4,
      perGuest: 3417,
      diningSales: 20500,
      splits: 1,
      joins: 0,
    },
  })
})

it('D12 verifies three shared tax allocations before sealing one $30 tender', async () => {
  const r = await start()
  await menuWith(['C12', 1295, 825])
  const ids = await friedRice(r)
  await discount(r, 200)
  await ok(await command([r], empty(3), equal(ids, 0, 1, 2)))
  await ok({ ...(await pay(r, 0, 1, 2)), tendered: 3000 })
  await clearAll(r)
  // An inconsistent saved split must not be sealed even if its receipt still balances.
  sql('UPDATE paid_lines SET total=total+1,subtotal=subtotal+1 WHERE rowid=1')
  await fail(close(r.dayId), 'UNFINISHED')
  sql('UPDATE paid_lines SET total=total-1,subtotal=subtotal-1 WHERE rowid=1')
  await ok(close(r.dayId))
  await restart()
  expect((await state()).days[0]!.report).toMatchObject({
    orders: 1,
    gross: 2740,
    discount: 200,
    subtotal: 2540,
    tax: 210,
    due: 2750,
    net: 2750,
    tendered: 3000,
    change: 250,
    metrics: {
      guests: 2,
      adjustments: 1,
      payments: 1,
      checks: 3,
      diningSales: 2540,
      perGuest: 1270,
      splits: 1,
    },
  })
  const snapshot = await state()
  const metrics = snapshot.days[0]!.report!.metrics!
  expect(metrics.orderIds).toEqual([r.orderId])
  const receipt = snapshot.settlements!.find((p) => p.id === metrics.paymentIds[0])!
  const lines = receipt.bills.flatMap((b) => b.lines)
  expect(new Set(lines.map((l) => l.portionId))).toEqual(new Set(ids))
  expect(lines.reduce((n, l) => n + l.total, 0)).toBe(2750)
})

it('F01 grouping, separating or relocating invalidates outstanding cash previews and vice versa', async () => {
  const a = await start(),
    b = await other(a)
  const ids = await friedRice(a)
  await ok(
    await command(
      [a],
      ids.map((id) => ({ portionIds: [id] })),
    ),
  )
  const merge = async () => ({
    ...base(),
    dayId: a.dayId,
    kind: 'mergeTables' as const,
    targets: await targets(),
  })
  const separate = async () => ({
    ...base(),
    dayId: a.dayId,
    kind: 'unmergeTables' as const,
    groupId: (await state()).groups![0]!.id,
    targets: await targets(),
  })
  const early = await pay(a, 0)
  await ok(await merge())
  await fail(early, 'VERSION_CONFLICT')
  const grouped = await pay(a, 0)
  const initial = await separate()
  await ok(initial)
  await fail(grouped, 'VERSION_CONFLICT')
  const moving = await pay(a, 0)
  const from = (await state()).dining!.sessions.find((t) => t.orderId === a.orderId)!
  await ok({
    ...base(),
    dayId: a.dayId,
    kind: 'moveTable',
    tableId: 'A06',
    sessionId: from.sessionId,
    version: from.version,
    orderVersion: from.orderVersion,
  })
  await fail(moving, 'VERSION_CONFLICT')
  const old = await merge()
  await ok(await pay(a, 0))
  await fail(old, 'VERSION_CONFLICT')
  await ok(await merge())
  const beforeVacating = await pay(a, 0)
  await ok({
    ...(await separate()),
    kind: 'vacateTable',
    tableId: 'A06',
    toTableId: 'A05',
    portionIds: [],
  })
  await fail(beforeVacating, 'VERSION_CONFLICT')
  const stale = await separate()
  await ok(await pay(a, 0))
  await fail(stale, 'VERSION_CONFLICT')
  expect((await state()).settlements).toHaveLength(2)
  expect((await state()).groups).toMatchObject([{ guests: 4, paid: 2740 }])
  expect((await state()).orders.find((o) => o.id === b.orderId)?.status).toBe('draft')
})

it('C21 rejects the old quote after a void even if the cashier reselects the same bill ID', async () => {
  const r = await start()
  const ids = await friedRice(r)
  await ok(await command([r], [{ portionIds: [...ids] }]))
  const preview = await pay(r, 0)
  await ok({ ...base(), ...(await live(r)), kind: 'cancelPortion', portionId: ids[0], ...auth })
  const before = await state()
  await fail(preview, 'VERSION_CONFLICT')
  await unchanged(before)
  const bill = (await plan()).bills[0]!
  expect(bill).toMatchObject({ id: preview.billIds[0], total: 1445 })
  await ok(await command([r], [{ id: bill.id, portionIds: [ids[1]] }]))
  await fail({ ...preview, ...base() }, 'VERSION_CONFLICT')
  await ok(await pay(r, 0))
  expect((await state()).settlements).toMatchObject([{ paid: 1445 }])
})

it('C04 a final return removes the settled order from a cross-table plan without stranding the other table', async () => {
  const a = await start(),
    b = await other(a)
  const [x, y] = await friedRice(a)
  const tea = await item(b, 'T01')
  await ok(send(await live(b), tea))
  await ok(await command([a, b], [{ portionIds: [x] }, { portionIds: [y, tea] }]))
  await ok(await pay(a, 0))
  const stale = await pay(b, 0)
  await ok({ ...base(), ...(await live(a)), kind: 'cancelPortion', portionId: y, ...auth })
  await restart()
  await fail(stale, 'VERSION_CONFLICT')
  const remaining = await plan()
  expect(remaining.orderIds).toEqual([b.orderId])
  expect(remaining.bills).toMatchObject([{ portionIds: [tea], total: 250 }])
  expect((await state()).dining!.sessions.find((t) => t.tableId === 'A03')).toMatchObject({
    settledAt: expect.any(String),
    paid: 1295,
  })
  if (!remaining.confirmed)
    await ok(await command([b], [{ id: remaining.bills[0]!.id, portionIds: [tea] }]))
  await ok(await pay(b, 0))
  expect((await state()).settlements).toHaveLength(2)
  await clearAll(a)
  await ok(close(a.dayId))
  expect((await state()).days[0]!.report).toMatchObject({ orders: 2, net: 1545 })
})

it('C16 C19 F02 records one change and two original bills, then replays after close', async () => {
  const { r } = await sample()
  const first = await plan()
  await ok(await pay(r, 0))
  const cmd = { ...(await pay(r, 0, 1)), actor: 'Demo Front' as const, tendered: 10000 }
  const receipt = await ok(cmd)
  expect(receipt.change).toBe(4000)
  await restart()
  expect(await ok(cmd)).toEqual(receipt)
  await fail({ ...cmd, tendered: 9999 }, 'COMMAND_MISMATCH')
  const s = await state()
  expect(s.settlements).toHaveLength(2)
  const cash = s.settlements!.find((v) => v.paid === 6000)!
  expect(cash).toMatchObject({
    dayId: r.dayId,
    tendered: 10000,
    change: 4000,
    actor: 'Demo Front',
    terminal: cmd.terminal,
    at: expect.any(String),
  })
  expect(cash.bills).toMatchObject(
    first.bills.slice(1, 3).map(({ id, name, total, number }) => ({
      id,
      name,
      total,
      number,
      lines: [{ orderId: r.orderId, tableId: 'A03', total }],
    })),
  )
  expect(s.orders[0]).toMatchObject({ splitPaid: 9300, total: 3200, check: { due: 3200 } })
  expect(await totals()).toEqual([3200])
  await fail(close(r.dayId), 'UNFINISHED')
  const last = await pay(r, 0)
  const result = await ok(last)
  await clearAll(r)
  await ok(close(r.dayId))
  await restart()
  expect(await ok(last)).toEqual(result)
  expect((await state()).days[0]!.report).toMatchObject({ orders: 1, net: 12500 })
})

it('C01 C15 C18 refuses insufficient tender and requires explicit large-change review', async () => {
  const r = await start()
  const ids = await friedRice(r)
  await ok(await command([r], empty(3), equal(ids, 0, 1, 2)))
  const cmd = await pay(r, 0)
  expect(cmd.tendered).toBe(914)
  const before = await state()
  expect(before.changeLimit).toBe(5000)
  await fail({ ...cmd, tendered: 900 }, 'INSUFFICIENT')
  await fail({ ...cmd, ...base(), tendered: 10000 }, 'CHANGE_REVIEW')
  await unchanged(before)
  await ok({ ...base(), kind: 'changeLimit', previous: 5000, amount: 50 })
  await restart()
  await fail({ ...cmd, ...base(), tendered: 1000 }, 'CHANGE_REVIEW')
  const result = await ok({ ...cmd, ...base(), tendered: 1000, reviewed: true })
  expect(result.change).toBe(86)
  expect(await totals()).toEqual([913, 913])
})

it('C17 F03 rolls back the first paid bill when the second write aborts', async () => {
  const { r } = await sample()
  const cmd = await pay(r, 1, 2)
  const before = await state()
  sql(
    "CREATE TRIGGER fault BEFORE INSERT ON paid_bills WHEN EXISTS(SELECT 1 FROM paid_bills) BEGIN SELECT RAISE(ABORT,'fault'); END",
  )
  await fail(cmd, 'INTERNAL')
  sql('DROP TRIGGER fault')
  await restart()
  await unchanged(before)
  expect((await state()).audit.filter((a) => a.commandId === cmd.commandId)).toMatchObject([
    { outcome: 'failure' },
  ])
  await ok(await pay(r, 2))
  await fail(cmd, 'VERSION_CONFLICT')
  expect(await totals()).toEqual([3300, 3100, 3200])
  expect((await state()).settlements).toMatchObject([{ paid: 2900 }])
})

for (const overlap of [true, false])
  it('C20 concurrent payments overlap=' + overlap, async () => {
    const { r } = await sample()
    const one = await pay(r, 1),
      two = await pay(r, ...(overlap ? [1, 2] : [2]))
    const outcomes = await Promise.all([post(one), post({ ...two, terminal: 'POS-02' })])
    expect(outcomes.filter((o) => o.ok)).toHaveLength(overlap ? 1 : 2)
    if (overlap)
      expect(outcomes.find((o) => !o.ok)).toMatchObject({ error: { code: 'VERSION_CONFLICT' } })
    await restart()
    const receipts = (await state()).settlements!
    expect(receipts.flatMap((s) => s.bills).filter((b) => b.name === 'B')).toHaveLength(1)
    expect(
      receipts.reduce((sum, p) => sum + p.paid, 0) + (await totals()).reduce((sum, n) => sum + n, 0),
    ).toBe(12500)
  })

it('B11 B12 pays one common check while only its settled table enters clearing', async () => {
  const a = await start(),
    b = await other(a)
  await menuWith(['D12', 12500], ['D18', 8000], ['T01', 500])
  const x = await item(a, 'D12'),
    y = await item(b, 'D18')
  await ok(send(await live(a), x))
  await ok(send(await live(b), y))
  await ok(await command([a, b], [{ portionIds: [x, y] }]))
  const stale = await pay(a, 0)
  const tea = await item(b, 'T01')
  await ok(send(await live(b), tea))
  await ok(await command([a, b], [{ portionIds: [x, y] }, { portionIds: [tea] }]))
  await fail(stale, 'VERSION_CONFLICT')
  await ok({ ...(await pay(a, 0)), reviewed: true })
  const s = await state()
  expect(s.settlements).toMatchObject([{ paid: 20500, bills: [{ total: 20500 }] }])
  expect(s.settlements![0]!.bills[0]!.lines.map((l) => l.tableId).sort()).toEqual(['A03', 'A05'])
  expect(s.dining!.sessions.find((t) => t.tableId === 'A03')).toMatchObject({
    paid: 12500,
    settledAt: expect.any(String),
  })
  expect(s.dining!.sessions.find((t) => t.tableId === 'A05')).toMatchObject({
    paid: 8000,
    settledAt: null,
  })
  expect(await totals()).toEqual([500])
  await ok(await pay(b, 0))
  await clearAll(a)
  await ok(close(a.dayId))
  expect((await state()).days[0]!.report).toMatchObject({ orders: 2, net: 21000 })
})
