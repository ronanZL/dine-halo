import { expect, it } from 'vitest'
import { demoManager, type DiningView, type State } from '@dinehalo/contracts'
import { demoMenu } from '@dinehalo/pricing'
import {
  add,
  autoClear,
  base,
  close,
  fail,
  ok,
  open,
  post,
  restart,
  seat,
  send,
  sql,
  state,
  useFixture,
} from './harness.ts'
import { makeM1 } from './m1-fixture.ts'

const lin = 'Demo Lin' as const
const wu = 'Demo Wu' as const
async function pair(guests = 2) {
  const dayId = (await ok(open())).entityId
  await ok({ ...seat(dayId), guests })
  await ok({ ...seat(dayId), guests, tableId: 'A05', actor: demoManager })
  return dayId
}
const source = (s: State, id: string) => s.dining!.sessions.find((t) => t.sourceTableId === id)!
const row = async (id = 'A03') => source(await state(), id)
const target = ({ sessionId, version, orderVersion }: DiningView) => ({
  sessionId,
  version,
  orderVersion,
})
const ref = (dayId: string, t: DiningView) => ({ dayId, orderId: t.orderId!, version: t.orderVersion! })
const merge = (dayId: string, ...tables: DiningView[]) => ({
  ...base(),
  dayId,
  kind: 'mergeTables' as const,
  targets: tables.map(target),
})
async function joint(dayId: string) {
  const s = await state()
  const g = s.groups![0]!
  const targets = s.dining!.sessions.filter((t) => t.groupId === g.id).map(target)
  return { ...base(), dayId, groupId: g.id, targets }
}
const split = async (dayId: string) => ({ ...(await joint(dayId)), kind: 'unmergeTables' as const })
const vacate = async (dayId: string, ...portionIds: string[]) => ({
  ...(await joint(dayId)),
  kind: 'vacateTable' as const,
  tableId: 'A05',
  toTableId: 'A03',
  portionIds,
})
const clear = (dayId: string, ...tables: DiningView[]) => ({
  ...base(),
  dayId,
  kind: 'clearTables' as const,
  targets: tables.map(({ sessionId, version }) => ({ sessionId, version })),
})
async function bill(dayId: string, id: string) {
  const r = ref(dayId, await row(id))
  const item = (await ok({ ...add(r), seatNo: 1 })).portionId!
  await ok(send({ ...r, version: r.version + 1 }, item))
}
async function cash(dayId: string, id: string) {
  const r = ref(dayId, await row(id))
  const order = (await state()).orders.find((o) => o.id === r.orderId)!
  return ok({ ...base(), ...r, kind: 'cash', checkId: order.check!.id, tendered: order.check!.due })
}
function unchanged(before: State, after: State) {
  for (const k of ['groups', 'vacancies', 'dining', 'orders', 'stock', 'tasks', 'tickets'] as const)
    expect(after[k]).toEqual(before[k])
}

it('D04 D05 moves all orders on a shared position and restores three tables atomically', async () => {
  const dayId = await pair()
  await ok({ ...seat(dayId), tableId: 'A06', guests: 2 })
  const tea = (await ok(add(ref(dayId, await row('A05'))))).portionId!
  const main = (await ok(add(ref(dayId, await row())))).portionId!
  await ok(merge(dayId, await row(), await row('A05'), await row('A06')))
  await ok(await vacate(dayId, tea))
  const before = await state()
  const move = { ...(await vacate(dayId, main)), tableId: 'A03', toTableId: 'A06' }
  await fail(move, 'LOCATION_REQUIRED')
  unchanged(before, await state())
  await ok({ ...move, ...base(), portionIds: [main, tea] })
  await restart()
  const combined = await state()
  expect(combined.groups).toMatchObject([{ tableIds: ['A06'], guests: 6, present: 6 }])
  expect(combined.vacancies).toHaveLength(2)
  const restore = ['A03', 'A05'].map((id) => ({
    sessionId: source(combined, id).sessionId,
    tableId: 'A07',
  }))
  await fail({ ...(await split(dayId)), restore }, 'OCCUPIED')
  unchanged(combined, await state())
  restore[1]!.tableId = 'A08'
  await ok({ ...(await split(dayId)), restore })
  const after = await state()
  expect(after.groups).toEqual([])
  expect(after.vacancies).toEqual(combined.vacancies)
  expect(after.dining!.sessions.map((s) => s.tableId).sort()).toEqual(['A06', 'A07', 'A08'])
})

it('D04 a vacated position blocks close independently of the completed group', async () => {
  const dayId = await pair()
  for (const id of ['A03', 'A05']) await bill(dayId, id)
  await ok(merge(dayId, await row(), await row('A05')))
  await ok(await vacate(dayId))
  await cash(dayId, 'A03')
  await cash(dayId, 'A05')
  await ok(clear(dayId, await row(), await row('A05')))
  await restart()
  const remaining = await state()
  expect(remaining.dining!.sessions).toEqual([])
  expect(remaining.vacancies).toMatchObject([{ tableId: 'A05' }])
  await fail(close(dayId), 'UNFINISHED')
  await fail({ ...seat(dayId), tableId: 'A05' }, 'OCCUPIED')
  await ok({ ...base(), kind: 'clearVacancy', dayId, vacancyId: remaining.vacancies![0]!.id })
  await ok(close(dayId))
})

it('E01 T06 H01 keeps four seat identities, independent checks and one rollup per group', async () => {
  const dayId = await pair()
  const menu = demoMenu()
  const codes = ['D12', 'D18', 'T01', 'A01']
  codes.forEach((code, i) => {
    menu.products.find((p) => p.code === code)!.base = 1000 + 100 * i
  })
  await ok({ ...base(), kind: 'activate', revision: 1, approvedBy: demoManager, reason: 'E01', menu })
  for (const [i, id] of ['A03', 'A05'].entries()) {
    const r = ref(dayId, await row(id))
    const ids = []
    for (const seatNo of [1, 2]) {
      const offer = (await state()).menu.find((o) => o.code === codes[2 * i + seatNo - 1])!
      const item = await ok({
        ...add({ ...r, version: seatNo }, []),
        seatNo,
        revision: offer.revision,
        code: offer.code,
        ...(offer.basis ? { basis: offer.basis } : {}),
      })
      ids.push(item.portionId!)
    }
    await ok(send({ ...r, version: 3 }, ...ids))
  }
  await ok({ ...seat(dayId), tableId: 'A06' })
  const before = await state()
  const a = source(before, 'A03'),
    b = source(before, 'A05')
  const cmd = merge(dayId, a, b)
  const result = await ok(cmd)
  await restart()
  expect(await ok(cmd)).toEqual(result)
  await fail({ ...cmd, targets: cmd.targets.toReversed() }, 'COMMAND_MISMATCH')
  const s = await state()
  expect(s.groups).toHaveLength(1)
  const group = s.groups![0]!
  expect(group).toMatchObject({
    guests: 4,
    present: 4,
    unknown: 0,
    due: 4600,
    paid: 0,
    settledAt: null,
    blockers: [],
  })
  expect([...group.tableIds].sort()).toEqual(['A03', 'A05'])
  expect(group.sessionIds).toHaveLength(2)
  expect(s.tasks).toEqual(before.tasks)
  expect(s.stock).toEqual(before.stock)
  expect(s.tasks).toHaveLength(4)
  for (const t of [a, b]) {
    const current = source(s, t.tableId)
    expect(current).toMatchObject({
      sessionId: t.sessionId,
      groupId: group.id,
      server: lin,
      previousServer: t.server,
      version: t.version + 1,
      orderVersion: 5,
    })
    const order = s.orders.find((o) => o.id === t.orderId)!
    expect(order.check).toEqual(before.orders.find((o) => o.id === t.orderId)!.check)
    expect(order.check!.due).toBe(t === a ? 2100 : 2500)
    expect(order.portions).toMatchObject(
      [1, 2].map((seatNo) => ({ seatNo, originTableId: t.tableId, creditedTo: t.server })),
    )
    await fail({ ...seat(dayId), tableId: t.tableId }, 'OCCUPIED')
  }
  const one = source(s, 'A03'),
    two = source(s, 'A05'),
    third = source(s, 'A06')
  await fail({ ...base(), dayId, ...target(one), kind: 'moveTable', tableId: 'A07' }, 'GROUP_REQUIRED')
  const handoff = {
    ...base(),
    dayId,
    kind: 'handoff' as const,
    policyVersion: 1,
    server: demoManager,
    targets: [one, third].map(target),
  } as const
  await fail(handoff, 'GROUP_REQUIRED')
  unchanged(s, await state())
  await ok({ ...handoff, ...base(), targets: [one, two, third, one].map(target) })
  for (const t of [one, two, third])
    expect(await row(t.tableId)).toMatchObject({ server: demoManager, version: t.version + 1 })
  expect((await state()).groups![0]).toMatchObject({ guests: 4, due: 4600 })
})

it('T03 tracks an unknown historical party once until corrected', async () => {
  await useFixture(async (path) => {
    await makeM1(path, 'same')
  })
  sql("INSERT INTO tables VALUES('A05',4)")
  await ok({ ...seat('d2'), tableId: 'A05' })
  await ok(merge('d2', await row('A05'), await row()))
  expect((await state()).groups).toMatchObject([{ guests: 2, present: 2, unknown: 1 }])
  const { sessionId, version } = await row()
  await ok({ ...base(), dayId: 'd2', kind: 'guests', sessionId, version, action: 'correct', count: 3 })
  await restart()
  expect((await state()).groups).toMatchObject([{ guests: 5, present: 5, unknown: 0 }])
})

it('H02 T10 restores original owners by default or by override after explicit additions', async () => {
  const dayId = await pair()
  await ok({ ...merge(dayId, await row(), await row('A05')), server: wu })
  for (const id of ['A03', 'A05']) expect((await row(id)).server).toBe(wu)
  const cmd = await split(dayId)
  const receipt = await ok(cmd)
  expect((await row()).server).toBe(lin)
  expect((await row('A05')).server).toBe(demoManager)
  await ok(merge(dayId, await row(), await row('A05')))
  expect(await ok(cmd)).toEqual(receipt)
  await bill(dayId, 'A03')
  const before = await state()
  const restore = [{ sessionId: source(before, 'A03').sessionId, server: wu }]
  await ok({ ...(await split(dayId)), restore })
  const after = await state()
  expect(after.groups).toEqual([])
  expect(after.tasks).toEqual(before.tasks)
  expect(after.stock).toEqual(before.stock)
  expect(source(after, 'A03')).toMatchObject({
    groupId: null,
    server: wu,
    originalServer: lin,
    guests: 2,
  })
  expect(source(after, 'A05')).toMatchObject({ groupId: null, server: demoManager, guests: 2 })
  expect(after.tasks).toMatchObject([{ tableId: 'A03' }])
})

it('T07 moves before grouping and hands pending work to a third server with the old seat intact', async () => {
  const dayId = await pair()
  await bill(dayId, 'A03')
  await bill(dayId, 'A05')
  const a = ref(dayId, await row())
  const id = (await ok({ ...add(a), seatNo: 1 })).portionId!
  await ok({ ...base(), ...a, version: a.version + 1, kind: 'holdPortion', portionId: id })
  const before = await state()
  await ok({ ...base(), dayId, ...target(await row()), kind: 'moveTable', tableId: 'A06' })
  await ok(merge(dayId, await row('A06'), await row('A05')))
  const { targets } = await joint(dayId)
  await ok({ ...base(), dayId, targets, kind: 'handoff', server: wu, policyVersion: 1 })
  const after = await state()
  expect(after.tasks).toEqual(before.tasks)
  expect(after.stock).toEqual(before.stock)
  expect(after.orders.find((o) => o.id === a.orderId)!.portions).toEqual(
    before.orders.find((o) => o.id === a.orderId)!.portions,
  )
  expect(source(after, 'A06')).toMatchObject({ originalServer: lin, previousServer: lin, server: wu })
  const cmd = {
    ...base(),
    ...ref(dayId, await row('A06')),
    kind: 'firePortion' as const,
    actor: wu,
    portionId: id,
  }
  expect(await ok(cmd)).toEqual(await ok(cmd))
  const next = await state()
  expect(next.tasks).toHaveLength(3)
  expect(next.tasks.find((t) => t.portionId === id)).toMatchObject({ tableId: 'A06', seatNo: 1 })
})

it('T09 T10 independent pre-merge cash remains locked when two continued orders are separated', async () => {
  const dayId = await pair()
  for (const id of ['A03', 'A05']) {
    await bill(dayId, id)
    await cash(dayId, id)
    const { sessionId, version } = await row(id)
    await ok({ ...base(), dayId, kind: 'continueDining', sessionId, version })
    await bill(dayId, id)
  }
  const before = await state()
  await ok(merge(dayId, await row(), await row('A05')))
  expect((await state()).groups).toMatchObject([{ due: 2590, paid: 2590, guests: 4, blockers: [] }])
  await ok(await split(dayId))
  const after = await state()
  expect(after.tasks).toEqual(before.tasks)
  expect(after.stock).toEqual(before.stock)
  for (const id of ['A03', 'A05']) {
    const old = source(before, id)
    expect(source(after, id)).toMatchObject({
      paid: 1295,
      lastPayment: old.lastPayment,
      orderId: old.orderId,
      guests: 2,
    })
  }
})

it('D04 automatic clearing releases only the vacated position, even after an overlapping retry', async () => {
  await autoClear()
  const dayId = await pair()
  await ok(merge(dayId, await row(), await row('A05')))
  const cmd = await vacate(dayId)
  const result = await ok(cmd)
  expect((await state()).vacancies).toEqual([])
  await ok({ ...seat(dayId), tableId: 'A05' })
  const before = await state()
  await restart()
  expect(await ok(cmd)).toEqual(result)
  unchanged(before, await state())
  expect(before.groups).toMatchObject([{ tableIds: ['A03'], guests: 4, present: 4 }])
})

it('T07 D04 D05 F10 relocates pending work, keeps the original seat, and survives reuse and replay', async () => {
  const dayId = await pair(3)
  await bill(dayId, 'A03')
  await bill(dayId, 'A05')
  const r = ref(dayId, await row('A05'))
  const held = (await ok({ ...add(r), seatNo: 2 })).portionId!
  await ok({ ...base(), ...r, version: r.version + 1, kind: 'holdPortion', portionId: held })
  const plain = (await ok(add({ ...r, version: r.version + 2 }))).portionId!
  const before = await state()
  await ok(merge(dayId, await row(), await row('A05')))
  const { sessionId, version } = await row('A05')
  await ok({ ...base(), dayId, kind: 'guests', action: 'leave', sessionId, version, count: 3 })
  const merged = await state()
  await fail(await vacate(dayId, plain), 'LOCATION_REQUIRED')
  await fail(await vacate(dayId, held), 'LOCATION_REQUIRED')
  unchanged(merged, await state())
  const cmd = await vacate(dayId, plain, held)
  sql("CREATE TRIGGER fault BEFORE INSERT ON vacancies BEGIN SELECT RAISE(ABORT,'fault'); END")
  await fail(cmd, 'INTERNAL')
  sql('DROP TRIGGER fault')
  unchanged(merged, await state())
  const receipt = await ok(cmd)
  const relocated = await state()
  expect(relocated.groups).toMatchObject([{ guests: 6, present: 3, tableIds: ['A03'] }])
  expect(relocated.vacancies).toMatchObject([{ tableId: 'A05' }])
  expect(source(relocated, 'A05')).toMatchObject({ sessionId, tableId: 'A03' })
  expect(relocated.orders.find((o) => o.id === r.orderId)?.portions).toEqual(
    before.orders.find((o) => o.id === r.orderId)?.portions,
  )
  expect(relocated.tasks).toEqual(before.tasks)
  expect(relocated.stock).toEqual(before.stock)
  await fail({ ...(await vacate(dayId, plain, held)), tableId: 'A03', toTableId: 'A05' }, 'LAST_TABLE')
  await fail(await split(dayId), 'LOCATION_REQUIRED')
  await fail({ ...seat(dayId), tableId: 'A05' }, 'OCCUPIED')
  const clearCmd = {
    ...base(),
    dayId,
    kind: 'clearVacancy' as const,
    vacancyId: relocated.vacancies![0]!.id,
  }
  const cleared = await ok(clearCmd)
  const newcomer = await ok({ ...seat(dayId), tableId: 'A05' })
  const reused = await state()
  await restart()
  expect(await ok(cmd)).toEqual(receipt)
  expect(await ok(clearCmd)).toEqual(cleared)
  await fail({ ...cmd, tableId: 'A03' }, 'COMMAND_MISMATCH')
  unchanged(reused, await state())
  const moved = ref(
    dayId,
    reused.dining!.sessions.find((t) => t.sessionId === sessionId)!,
  )
  await ok(send(moved, plain))
  await ok({ ...base(), ...moved, version: moved.version + 1, kind: 'firePortion', portionId: held })
  const final = await state()
  expect(final.orders.find((o) => o.id === newcomer.entityId)?.portions).toEqual([])
  expect(final.tasks).toHaveLength(4)
  for (const id of [plain, held])
    expect(final.tasks.find((t) => t.portionId === id)?.tableId).toBe('A03')
  await fail({ ...(await split(dayId)), restore: [{ sessionId, tableId: 'A05' }] }, 'OCCUPIED')
  unchanged(final, await state())
  await ok({ ...(await split(dayId)), restore: [{ sessionId, tableId: 'A07' }] })
  expect((await state()).dining!.sessions.find((t) => t.sessionId === sessionId)?.tableId).toBe('A07')
})

it('T11 requires explicit ownership before cash or separation without duplicating the kitchen task', async () => {
  const dayId = await pair()
  await fail({ ...add(ref(dayId, await row())), shared: true }, 'INVALID')
  await ok(merge(dayId, await row(), await row('A05')))
  const r = ref(dayId, await row())
  await fail({ ...add(r), shared: true, seatNo: 1 }, 'INVALID')
  const id = (await ok({ ...add(r), shared: true })).portionId!
  const receipt = await ok(send({ ...r, version: r.version + 1 }, id))
  const pending = await state()
  expect(pending.groups![0]!.blockers.join()).toContain(id)
  expect(pending.orders.find((o) => o.id === r.orderId)?.portions[0]?.shared).toBe(true)
  await fail(await split(dayId), 'GROUP_BLOCKED')
  const current = ref(dayId, await row())
  await fail(
    { ...base(), ...current, kind: 'cash', checkId: receipt.checkId!, tendered: 1300 },
    'GROUP_BLOCKED',
  )
  unchanged(pending, await state())
  const resolve = { ...base(), ...current, kind: 'resolveShared' as const, portionId: id }
  const result = await ok(resolve)
  expect(await ok(resolve)).toEqual(result)
  expect((await state()).groups![0]!.blockers).toEqual([])
  await ok(await split(dayId))
  const after = await state()
  expect(after.tasks).toEqual(pending.tasks)
  expect(after.stock).toEqual(pending.stock)
  expect(after.orders.find((o) => o.id === r.orderId)?.portions[0]?.shared).toBe(false)
})

it('T11 T12 refuses separation for cross-table allocation and cross-table payment fixtures after restart', async () => {
  const dayId = await pair()
  for (const id of ['A03', 'A05']) await bill(dayId, id)
  await ok(merge(dayId, await row(), await row('A05')))
  const pending = await state()
  const [a, b] = ['A03', 'A05'].map(
    (id) => pending.orders.find((o) => o.id === source(pending, id).orderId)!.check!.id,
  )
  // Emulate a future editor putting both portions onto one check. Preserve totals.
  sql(`UPDATE check_allocations SET check_id='${a}' WHERE check_id='${b}';
       UPDATE checks SET due=CASE WHEN id='${a}' THEN 2590 ELSE 0 END;`)
  await fail(await split(dayId), 'GROUP_BLOCKED')
  expect((await state()).groups![0]!.blockers).toContain('跨桌账单 ' + a)
  sql(`UPDATE check_allocations SET check_id='${b}' WHERE portion_id='${pending.orders.find((o) => o.check?.id === b)!.portions[0]!.id}';
       UPDATE checks SET due=1295;`)
  expect((await state()).groups![0]!.blockers).toEqual([])
  await cash(dayId, 'A03')
  await cash(dayId, 'A05')
  // Model one cash payment covering two distinct original checks.
  sql(`UPDATE payment_allocations SET payment_id=(SELECT id FROM payments WHERE check_id='${a}') WHERE check_id='${b}';
       DELETE FROM payment_service WHERE payment_id=(SELECT id FROM payments WHERE check_id='${b}');
       DELETE FROM payments WHERE check_id='${b}';
       UPDATE payments SET paid=2590,tendered=2590;`)
  await restart()
  const paid = await state()
  expect(paid.groups![0]!.blockers).toContain(
    '跨桌付款 ' + paid.orders.find((o) => o.check?.id === a)!.payment!.id,
  )
  expect(paid.groups![0]).toMatchObject({ paid: 2590, due: 0 })
  await fail(await split(dayId), 'GROUP_BLOCKED')
  unchanged(paid, await state())
  // Physical relocation is still possible even though the payment forbids separation.
  const { sessionId, version } = source(paid, 'A05')
  await ok({ ...base(), dayId, kind: 'continueDining', sessionId, version })
  const r = ref(dayId, await row('A05'))
  const portionId = (await ok(add(r))).portionId!
  await ok({ ...base(), ...r, kind: 'holdPortion', version: 2, portionId })
  await ok(await vacate(dayId, portionId))
  await ok({ ...base(), ...ref(dayId, await row('A05')), kind: 'firePortion', portionId })
  const relocated = await state()
  expect(relocated.groups).toMatchObject([
    { tableIds: ['A03'], paid: 2590, due: 1295, blockers: paid.groups![0]!.blockers },
  ])
  expect(relocated.tasks.find((t) => t.portionId === portionId)?.tableId).toBe('A03')
  for (const old of paid.orders)
    expect(relocated.orders.find((o) => o.id === old.id)?.payment).toEqual(old.payment)
})

for (const auto of [true, false])
  it('D04 independent cash waits for every member before clearing, auto=' + auto, async () => {
    if (auto) await autoClear()
    const dayId = await pair()
    for (const id of ['A03', 'A05']) await bill(dayId, id)
    await ok(merge(dayId, await row(), await row('A05')))
    await cash(dayId, 'A03')
    expect((await state()).groups).toMatchObject([{ paid: 1295, due: 1295, settledAt: null }])
    await fail(seat(dayId), 'OCCUPIED')
    await fail(close(dayId), 'UNFINISHED')
    await cash(dayId, 'A05')
    if (!auto) {
      const paid = await state()
      expect(paid.groups).toMatchObject([{ paid: 2590, due: 0, settledAt: expect.any(String) }])
      await fail(clear(dayId, await row()), 'GROUP_REQUIRED')
      await fail(close(dayId), 'UNFINISHED')
      unchanged(paid, await state())
      await ok(clear(dayId, await row(), await row('A05')))
    }
    expect((await state()).dining!.sessions).toEqual([])
    expect((await state()).groups).toEqual([])
    await ok(close(dayId))
    expect((await state()).days[0]?.report).toMatchObject({ orders: 2, net: 2590 })
  })

it('T06 checks every version, serializes overlapping merges and rolls back failed separation', async () => {
  const dayId = await pair()
  await ok({ ...seat(dayId), tableId: 'A06' })
  const a = await row(),
    b = await row('A05'),
    c = await row('A06')
  const before = await state()
  await fail(merge(dayId, a, { ...b, orderVersion: 2 }), 'VERSION_CONFLICT')
  const cmd = merge(dayId, a, b)
  sql("CREATE TRIGGER fault BEFORE UPDATE ON commands BEGIN SELECT RAISE(ABORT,'fault'); END")
  await fail(cmd, 'INTERNAL')
  sql('DROP TRIGGER fault')
  unchanged(before, await state())
  const outcomes = await Promise.all([post(cmd), post({ ...merge(dayId, a, c), terminal: 'POS-02' })])
  expect(outcomes.filter((o) => o.ok)).toHaveLength(1)
  const after = await state()
  expect(after.groups).toHaveLength(1)
  expect(after.groups![0]!.sessionIds).toHaveLength(2)
  const separate = await split(dayId)
  sql("CREATE TRIGGER fault BEFORE UPDATE ON commands BEGIN SELECT RAISE(ABORT,'fault'); END")
  await fail(separate, 'INTERNAL')
  sql('DROP TRIGGER fault')
  unchanged(after, await state())
  await ok(add(ref(dayId, await row())))
  await fail(separate, 'VERSION_CONFLICT')
  expect((await state()).groups).toHaveLength(1)
})
