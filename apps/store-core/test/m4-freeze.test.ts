import { expect, it } from 'vitest'
import { base, fail, ok, post, restart, send, start, state } from './harness.ts'
import { command, item, live, menuWith, other, plan } from './split-fixture.ts'

const targets = async () =>
  (await state()).dining!.sessions.map(({ sessionId, version, orderVersion }) => ({
    sessionId,
    version,
    orderVersion,
  }))
const merge = async (dayId: string) => ({
  ...base(),
  kind: 'mergeTables' as const,
  dayId,
  targets: await targets(),
})
const unmerge = async (dayId: string) => ({
  ...base(),
  kind: 'unmergeTables' as const,
  dayId,
  groupId: (await state()).groups![0]!.id,
  targets: await targets(),
})

async function pair() {
  const a = await start(),
    b = await other(a)
  await menuWith(['D12', 1000, 0], ['D18', 1100, 0], ['T01', 1200, 0], ['A01', 1300, 0])
  const x = await item(a, 'D12', { seatNo: 1 }),
    y = await item(a, 'D18', { seatNo: 2 })
  await ok(send(await live(a), x, y))
  const u = await item(b, 'T01', { seatNo: 1 }),
    v = await item(b, 'A01', { seatNo: 2 })
  await ok(send(await live(b), u, v))
  return { a, x, y }
}

it('E01-C discarded preview leaves no command, duplicate confirms and restart preserve both entries', async () => {
  const { a } = await pair()
  const discarded = await merge(a.dayId)
  expect((await state()).groups).toEqual([])
  const c = await merge(a.dayId)
  expect(c.commandId).not.toBe(discarded.commandId)
  const [one, two] = await Promise.all([post(c), post(c)])
  expect(one.ok).toBe(true)
  expect(two).toEqual(one)
  await restart()
  expect(await post(c)).toEqual(one)
  const s = await state()
  expect(s.groups).toMatchObject([
    { guests: 4, due: 4600, tableIds: expect.arrayContaining(['A03', 'A05']) },
  ])
  expect(s.dining!.sessions.map((t) => t.groupId)).toEqual([s.groups![0]!.id, s.groups![0]!.id])
  expect(s.orders.flatMap((o) => o.portions)).toHaveLength(4)
  expect(s.audit.filter((a) => a.kind === 'mergeTables')).toHaveLength(1)
  await ok(await unmerge(a.dayId))
  await ok(await merge(a.dayId))
  const current = (await state()).groups!
  expect(current[0]!.id).not.toBe(s.groups![0]!.id)
  expect(await post(c)).toEqual(one)
  expect((await state()).groups).toEqual(current)
})

async function extra() {
  const { a, x, y } = await pair()
  await ok(await command([a], [{ portionIds: [x] }, { portionIds: [y] }]))
  const p = await plan()
  await ok({
    ...base(),
    dayId: a.dayId,
    kind: 'payBills',
    planId: p.id,
    quote: p.quote!,
    billIds: [p.bills[0]!.id],
    tendered: p.bills[0]!.total,
  })
  const child = await ok({ ...base(), ...(await live(a)), kind: 'addOn' })
  const next = { ...a, orderId: child.entityId }
  const z = await item(next, 'T01')
  await ok(send(await live(next), z))
  return { a, next, y, z }
}

it('T11 combining the original and add-on from one session does not link two tables', async () => {
  const { a, next, y, z } = await extra()
  await ok(await merge(a.dayId))
  await ok(await command([a, next], [{ portionIds: [y, z] }]))
  expect((await state()).groups![0]!.blockers).toEqual([])
  await ok(await unmerge(a.dayId))
  expect((await plan()).bills[0]!.total).toBe(2300)
})

it('F01 editing the earlier order with an active add-on invalidates a merge preview', async () => {
  const { a } = await extra()
  const preview = await merge(a.dayId)
  await item(a, 'T01')
  await fail(preview, 'VERSION_CONFLICT')
})
