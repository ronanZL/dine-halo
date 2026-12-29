import { expect, it } from 'vitest'
import { demoManager, type DiningView, type ServicePolicy } from '@dinehalo/contracts'
import {
  add,
  base,
  fail,
  open,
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

const front = 'Demo Front' as const
const lin = 'Demo Lin' as const
const wu = 'Demo Wu' as const
const table = async (id = 'A03') => (await state()).dining!.sessions.find((s) => s.tableId === id)!
const target = ({ sessionId, version, orderVersion }: DiningView) => ({
  sessionId,
  version,
  orderVersion,
})
const move = (dayId: string, s: DiningView, tableId = 'A06') => ({
  ...base(),
  dayId,
  ...target(s),
  tableId,
  kind: 'moveTable' as const,
})
const handoff = (dayId: string, ...rows: DiningView[]) =>
  ({
    ...base(),
    dayId,
    kind: 'handoff',
    server: demoManager,
    policyVersion: 1,
    targets: rows.map(target),
  }) as const
async function policy(change: Partial<ServicePolicy>) {
  const cmd = { ...base(), kind: 'servicePolicy' as const, ...(await state()).service!, ...change }
  const result = await ok(cmd)
  expect(await ok(cmd)).toEqual(result)
  await fail({ ...cmd, ...base() }, 'VERSION_CONFLICT')
}
async function cash(r: Ref) {
  const id = (await ok(add(r))).portionId!
  const checkId = (await ok(send({ ...r, version: 2 }, id))).checkId!
  const cmd = {
    ...base(),
    ...r,
    version: 3,
    kind: 'cash' as const,
    actor: front,
    checkId,
    tendered: 1300,
  }
  const result = await ok(cmd)
  return { cmd, result }
}

it('T04 moves all states together, preserves dispatch history, and fires at the new table', async () => {
  const r = await start()
  const first = (await ok({ ...add(r), seatNo: 1 })).portionId!
  const held = (await ok({ ...add({ ...r, version: 2 }), seatNo: 2 })).portionId!
  await ok(add({ ...r, version: 3 }))
  await ok({ ...base(), ...r, kind: 'holdPortion', version: 4, portionId: held })
  await ok(send({ ...r, version: 5 }, first))
  const old = await table()
  const before = await state()
  const cmd = { ...move(r.dayId, old), actor: wu }
  sql("CREATE TRIGGER fault BEFORE INSERT ON assignments BEGIN SELECT RAISE(ABORT,'fault'); END")
  await fail(cmd, 'INTERNAL')
  sql('DROP TRIGGER fault')
  expect(await table()).toEqual(old)
  expect((await state()).orders).toEqual(before.orders)
  const receipt = await ok(cmd)
  const after = await state()
  expect(after.dining!.sessions).toEqual([
    { ...old, tableId: 'A06', sourceTableId: 'A06', version: old.version + 1, orderVersion: 7 },
  ])
  expect(after.orders).toEqual([{ ...before.orders[0], tableId: 'A06', version: 7 }])
  expect(after.tasks).toEqual(before.tasks)
  expect(after.tasks[0]?.tableId).toBe('A03')
  expect(after.stock).toEqual(before.stock)
  expect(after.tickets).toEqual(before.tickets)
  expect(after.audit[0]).toMatchObject({ actor: wu, kind: 'moveTable', at: expect.any(String) })
  for (const id of ['A03', 'A06']) expect(after.audit[0]?.detail).toContain(id)
  await ok(seat(r.dayId))
  await restart()
  expect(await ok(cmd)).toEqual(receipt)
  await fail({ ...cmd, actor: front }, 'COMMAND_MISMATCH')
  await fail({ ...cmd, ...base(), tableId: 'A07' }, 'VERSION_CONFLICT')
  await ok({ ...base(), ...r, version: 7, kind: 'firePortion', portionId: held })
  expect((await state()).tasks).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ portionId: first, tableId: 'A03' }),
      expect.objectContaining({ portionId: held, tableId: 'A06' }),
    ]),
  )
  await ok({
    ...base(),
    ...r,
    version: 8,
    kind: 'cancelPortion',
    portionId: first,
    reason: 'wrong item',
    approvedBy: demoManager,
  })
  await ok(move(r.dayId, await table('A06'), 'A07'))
  await ok(move(r.dayId, await table('A07'), 'A06'))
  expect((await table('A06')).sessionId).toBe(old.sessionId)
  expect((await state()).tickets).toMatchObject([{ tableId: 'A06' }])
})

it('T04 allows editing an inherited seat on a smaller table without admitting new invalid seats', async () => {
  const dayId = (await ok(open())).entityId
  const orderId = (await ok({ ...seat(dayId), tableId: 'A08' })).entityId
  const portionId = (await ok({ ...add({ dayId, orderId, version: 1 }), seatNo: 8 })).portionId!
  await ok(move(dayId, await table('A08'), 'A03'))
  const ref = { dayId, orderId, version: 3 }
  const edit = {
    ...base(),
    ...ref,
    kind: 'editPortion' as const,
    portionId,
    seatNo: 8,
    choices: ['egg', 'fried'],
  }
  await fail({ ...add(ref), seatNo: 8 }, 'INVALID_SEAT')
  await fail({ ...edit, ...base(), seatNo: 7 }, 'INVALID_SEAT')
  await ok(edit)
  expect((await state()).orders[0]).toMatchObject({
    tableId: 'A03',
    version: 4,
    portions: [{ id: portionId, seatNo: 8, originTableId: 'A08', total: 1445 }],
  })
})

it('T05 rejects occupied, missing and stale targets and serializes two terminals claiming one table', async () => {
  const r = await start()
  const a = await table()
  await ok({ ...seat(r.dayId), tableId: 'A04' })
  const b = await table('A04')
  await fail(move(r.dayId, a, 'A03'), 'INVALID')
  await fail(move(r.dayId, a, 'A04'), 'OCCUPIED')
  await fail(move(r.dayId, a, 'A99'), 'NOT_FOUND')
  await ok(add(r))
  await fail(move(r.dayId, a), 'VERSION_CONFLICT')
  const fresh = await table()
  await fail({ ...move(r.dayId, fresh), orderVersion: null }, 'VERSION_CONFLICT')
  const outcomes = await Promise.all([
    post(move(r.dayId, fresh)),
    post({ ...move(r.dayId, b), terminal: 'POS-02' }),
  ])
  expect(outcomes.filter((o) => o.ok)).toHaveLength(1)
  expect(outcomes.find((o) => !o.ok)).toMatchObject({ error: { code: 'OCCUPIED' } })
  const rows = (await state()).dining!.sessions
  expect(rows.map((s) => s.sessionId).sort()).toEqual([a.sessionId, b.sessionId].sort())
  expect(rows.filter((s) => s.tableId === 'A06')).toHaveLength(1)
  expect(rows.find((s) => s.tableId !== 'A06')).toEqual(
    rows.some((s) => s.tableId === 'A03') ? fresh : b,
  )
})

it('T08 keeps a paid visit locked through transfer, reuse and a new order in the same session', async () => {
  const r = await start()
  const { cmd, result } = await cash(r)
  const paid = await table()
  expect(paid).toMatchObject({
    orderVersion: null,
    lastPayment: { collectedBy: front, tableId: 'A03', paid: 1295 },
  })
  await ok(move(r.dayId, paid))
  await ok(seat(r.dayId))
  await restart()
  expect(await ok(cmd)).toEqual(result)
  const moved = await table('A06')
  expect(moved.lastPayment).toEqual(paid.lastPayment)
  const next = await ok({
    ...base(),
    dayId: r.dayId,
    kind: 'continueDining',
    sessionId: moved.sessionId,
    version: moved.version,
  })
  await cash({ ...r, orderId: next.entityId })
  expect(await table('A06')).toMatchObject({ guests: 2, paid: 2590, lastPayment: { tableId: 'A06' } })
  expect((await state()).orders.find((o) => o.id === r.orderId)?.payment).toEqual(paid.lastPayment)
  expect(await table()).toMatchObject({ paid: 0, lastPayment: null })
})

it('H01 de-duplicates sessions, validates all versions, and rolls back a second-table failure', async () => {
  const r = await start()
  for (const tableId of ['A05', 'A06']) await ok({ ...seat(r.dayId), tableId })
  const a = await table()
  const b = await table('A06')
  const skipped = await table('A05')
  const before = await state()
  const cmd = handoff(r.dayId, a, a, b)
  await fail(handoff(r.dayId, a, { ...a, version: a.version + 1 }), 'VERSION_CONFLICT')
  await fail(handoff(r.dayId, a, { ...b, orderVersion: 2 }), 'VERSION_CONFLICT')
  sql(`CREATE TRIGGER fault BEFORE UPDATE OF server ON dining_sessions
    WHEN EXISTS(SELECT 1 FROM dining_sessions WHERE server='Demo Chen')
    BEGIN SELECT RAISE(ABORT,'fault'); END`)
  await fail(cmd, 'INTERNAL')
  sql('DROP TRIGGER fault')
  expect((await state()).dining).toEqual(before.dining)
  expect((await state()).orders).toEqual(before.orders)
  const result = await ok(cmd)
  await restart()
  expect(await ok(cmd)).toEqual(result)
  await fail({ ...cmd, server: wu }, 'COMMAND_MISMATCH')
  await fail({ ...cmd, ...base() }, 'VERSION_CONFLICT')
  for (const row of [a, b])
    expect(await table(row.tableId)).toEqual({
      ...row,
      version: row.version + 1,
      orderVersion: 2,
      server: demoManager,
    })
  expect(await table('A05')).toEqual(skipped)
  await fail(add(r), 'VERSION_CONFLICT')
})

it('H03 enforces receiver and manager approval against the current policy, and records the actors', async () => {
  const { dayId } = await start()
  const row = await table()
  expect((await state()).service).toEqual({
    version: 1,
    handoff: 'direct',
    assistance: 'open',
    credit: 'item',
  })
  await policy({ handoff: 'receiver' })
  const old = handoff(dayId, row)
  await fail(old, 'VERSION_CONFLICT')
  const cmd = { ...handoff(dayId, row), actor: front, policyVersion: 2 }
  await fail(cmd, 'APPROVAL_REQUIRED')
  await fail({ ...cmd, ...base(), confirmedBy: lin }, 'APPROVAL_REQUIRED')
  expect(await table()).toEqual(row)
  const approved = { ...cmd, ...base(), confirmedBy: demoManager } as const
  const result = await ok(approved)
  expect((await state()).audit[0]).toMatchObject({
    actor: front,
    kind: 'handoff',
    detail: expect.stringContaining('confirmedBy'),
  })
  const current = await table()
  await policy({ handoff: 'manager' })
  await restart()
  expect(await ok(approved)).toEqual(result)
  const next = { ...handoff(dayId, current), server: wu, policyVersion: 3 }
  await fail({ ...next, confirmedBy: wu }, 'APPROVAL_REQUIRED')
  expect(await table()).toEqual(current)
  await ok({ ...next, ...base(), approvedBy: demoManager })
  expect((await state()).audit[0]).toMatchObject({
    actor: lin,
    kind: 'handoff',
    detail: expect.stringContaining('approvedBy'),
  })
  expect(await table()).toMatchObject({ server: wu, originalServer: lin })
})

it('H04 retains item credit independently from entry, collection, handoff and reporting policy', async () => {
  const r = await start()
  const id = (await ok({ ...add(r), actor: front })).portionId!
  await ok(handoff(r.dayId, await table()))
  const second = (await ok({ ...add({ ...r, version: 3 }), actor: demoManager })).portionId!
  const checkId = (await ok(send({ ...r, version: 4 }, id, second))).checkId!
  await ok({ ...base(), ...r, kind: 'cash', version: 5, actor: front, checkId, tendered: 2600 })
  const before = await state()
  expect(before.orders[0]).toMatchObject({
    originalServer: lin,
    server: demoManager,
    payment: { paid: 2590, collectedBy: front, tableId: 'A03' },
    portions: [
      { id, enteredBy: front, creditedTo: lin, originTableId: 'A03' },
      { id: second, enteredBy: demoManager, creditedTo: demoManager, originTableId: 'A03' },
    ],
  })
  for (const credit of ['original', 'last'] as const) {
    await policy({ credit })
    await restart()
    const current = await state()
    expect(current.service?.credit).toBe(credit)
    expect(current.orders).toEqual(before.orders)
    expect(current.audit.filter((a) => a.kind !== 'servicePolicy')).toEqual(before.audit)
  }
})

it('H05 transfers held and sent portions, discounts and settled checks without side effects', async () => {
  const r = await start()
  const first = (await ok(add(r))).portionId!
  const held = (await ok(add({ ...r, version: 2 }))).portionId!
  await ok({ ...base(), ...r, kind: 'holdPortion', version: 3, portionId: held })
  await ok(send({ ...r, version: 4 }, first))
  const third = await ok({ ...seat(r.dayId), tableId: 'A05' })
  const other = { ...r, orderId: third.entityId }
  const id = (await ok(add(other))).portionId!
  await ok(send({ ...other, version: 2 }, id))
  await ok({
    ...base(),
    ...other,
    version: 3,
    kind: 'discount',
    mode: 'fixed',
    value: 95,
    approvedBy: demoManager,
    reason: 'test',
  })
  const second = await ok({ ...seat(r.dayId), tableId: 'A06' })
  const { cmd, result } = await cash({ ...r, orderId: second.entityId })
  const before = await state()
  await ok(handoff(r.dayId, await table(), await table('A05'), await table('A06')))
  expect(await ok(cmd)).toEqual(result)
  const after = await state()
  for (const k of ['tasks', 'tickets', 'stock'] as const) expect(after[k]).toEqual(before[k])
  for (const order of before.orders) {
    const next = after.orders.find((o) => o.id === order.id)!
    expect(next.portions).toEqual(order.portions)
    expect(next.check).toEqual(order.check)
    expect(next.payment).toEqual(order.payment)
  }
  expect(await table('A06')).toMatchObject({ server: demoManager, orderId: null, paid: 1295 })
  expect(after.audit.filter((a) => a.kind === 'discount')).toEqual(
    before.audit.filter((a) => a.kind === 'discount'),
  )
})

it('H06 checks assistance on each operation and keeps manager authorization for voids separate', async () => {
  const r = await start()
  const id = (await ok({ ...add(r), actor: demoManager })).portionId!
  expect((await state()).orders[0]?.portions[0]).toMatchObject({
    enteredBy: demoManager,
    creditedTo: lin,
  })
  await policy({ assistance: 'owner' })
  const ref = { ...r, version: 2 }
  await fail({ ...add(ref), actor: wu, assistedBy: demoManager }, 'FORBIDDEN')
  await fail({ ...send(ref, id), actor: wu }, 'FORBIDDEN')
  await policy({ assistance: 'approval' })
  await fail({ ...add(ref), actor: wu }, 'APPROVAL_REQUIRED')
  await fail({ ...add(ref), actor: wu, assistedBy: front }, 'APPROVAL_REQUIRED')
  await ok({ ...add(ref), actor: wu, assistedBy: lin })
  const added = (await state()).audit[0]!
  expect(added).toMatchObject({ kind: 'add', actor: wu, outcome: 'success' })
  expect(JSON.parse(added.detail)).toMatchObject({ assistedBy: lin })
  const dispatch = { ...send({ ...r, version: 3 }, id), actor: wu }
  await fail(dispatch, 'APPROVAL_REQUIRED')
  await ok({ ...dispatch, ...base(), assistedBy: demoManager })
  const cancel = {
    ...base(),
    ...r,
    version: 4,
    kind: 'cancelPortion' as const,
    actor: wu,
    assistedBy: lin,
    portionId: id,
    reason: 'test',
  }
  await fail(cancel, 'APPROVAL_REQUIRED')
  await ok({ ...cancel, ...base(), approvedBy: demoManager })
  expect((await state()).tickets).toMatchObject([{ kind: 'void', approvedBy: demoManager }])
  expect((await table()).server).toBe(lin)
})

it('H06 revokes the former owner’s approval immediately on handoff', async () => {
  const r = await start()
  await policy({ assistance: 'approval' })
  const cmd = { ...add(r), actor: front, assistedBy: lin }
  const receipt = await ok(cmd)
  await ok({ ...handoff(r.dayId, await table()), policyVersion: 2, server: wu })
  expect(await ok(cmd)).toEqual(receipt)
  await fail({ ...cmd, ...base(), version: 3 }, 'APPROVAL_REQUIRED')
  await ok({ ...cmd, ...base(), version: 3, assistedBy: wu })
  expect((await state()).orders[0]?.portions).toMatchObject([
    { enteredBy: front, creditedTo: lin },
    { enteredBy: front, creditedTo: wu },
  ])
})
