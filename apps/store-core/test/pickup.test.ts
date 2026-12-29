import { demoMenu } from '@dinehalo/pricing'
import { demoManager } from '@dinehalo/contracts'
import { it, expect, beforeEach } from 'vitest'
import {
  autoClear,
  app,
  base,
  ok,
  fail,
  open,
  post,
  state,
  send,
  add,
  close,
  sql,
  restart,
  file,
  seat,
} from './harness.ts'
import { initialize } from '../src/platform/database.ts'
import { restoreQualityFixture } from './quality-fixture.ts'
import { command, empty, equal, plan } from './split-fixture.ts'
import { localMinute, resolveMinute } from '@dinehalo/domain-primitives'
const zone = 'America/New_York'
beforeEach(() => {
  const hour = Number(localMinute(new Date(), zone).slice(11, 13))
  sql('UPDATE stores SET cutoff=' + ((hour + 12) % 24))
})
async function reservation() {
  const token: string = (
    await app.inject({
      method: 'POST',
      url: '/api/contact',
      payload: { terminal: 'POS-01', action: 'seal', phone: '2125550138' },
    })
  ).json().token
  return {
    source: 'phone' as const,
    name: '小林',
    tail: '0138',
    token,
    due: localMinute(new Date(Date.now() + 15 * 60000), zone),
  }
}
const order = (dayId: string, mode: 'eatIn' | 'toGo' = 'toGo') => ({
  ...base(),
  kind: 'quick' as const,
  dayId,
  mode,
  code: 'D12',
  choices: [] as string[],
  revision: 1,
})
const action = (
  dayId: string,
  orderId: string,
  version: number,
  step: 'ready' | 'undo' | 'collect',
) => ({ ...base(), kind: 'pickup' as const, dayId, orderId, version, step })
it('T05 excludes quick orders and timed reservations from transfer, handoff and grouping', async () => {
  const dayId = (await ok(open())).entityId
  await ok(order(dayId, 'eatIn'))
  await ok({ ...order(dayId), reservation: await reservation() })
  const before = await state()
  expect(before.orders).toHaveLength(2)
  for (const o of before.orders) {
    const target = { sessionId: o.sessionId, version: 1, orderVersion: o.version }
    await fail({ ...base(), dayId, ...target, kind: 'moveTable', tableId: 'A06' }, 'VERSION_CONFLICT')
    await fail(
      { ...base(), dayId, kind: 'handoff', targets: [target], server: demoManager, policyVersion: 1 },
      'VERSION_CONFLICT',
    )
  }
  expect((await state()).orders).toEqual(before.orders)
  expect((await state()).dining!.sessions).toEqual([])
  await ok(seat(dayId))
  const dining = await state()
  const { sessionId, version, orderVersion } = dining.dining!.sessions[0]!
  for (const o of before.orders) {
    const targets = [
      { sessionId, version, orderVersion },
      { sessionId: o.sessionId, version: 1, orderVersion: o.version },
    ]
    await fail({ ...base(), kind: 'mergeTables', dayId, targets }, 'VERSION_CONFLICT')
  }
  expect((await state()).dining).toEqual(dining.dining)
  expect((await state()).groups).toEqual([])
})
async function make(dayId: string, book = true) {
  const first = await ok({ ...order(dayId), ...(book ? { reservation: await reservation() } : {}) })
  const r = { dayId, orderId: first.entityId, version: 1 }
  const sent = await ok(send(r, first.portionId!))
  const pay = {
    ...base(),
    ...r,
    kind: 'cash' as const,
    checkId: sent.checkId!,
    version: 2,
    tendered: 2000,
  }
  return { r, pay, first }
}
it('C05 reconciles split cash with a quick order and a paid reservation collected in a later batch', async () => {
  await autoClear()
  const dayId = (await ok(open())).entityId
  const orderId = (await ok(seat(dayId))).entityId
  const r = { dayId, orderId, version: 1 }
  const portion = (await ok(add(r))).portionId!
  await ok(send({ ...r, version: 2 }, portion))
  await ok(await command([r], empty(2), equal([portion], 0, 1)))
  const current = await plan()
  await ok({
    ...base(),
    kind: 'payBills',
    dayId,
    planId: current.id,
    quote: current.quote!,
    billIds: current.bills.map((b) => b.id),
    tendered: 1300,
  })
  const walk = await ok(order(dayId, 'eatIn'))
  const ref = { dayId, orderId: walk.entityId, version: 1 }
  const sent = await ok(send(ref, walk.portionId!))
  await ok({ ...base(), ...ref, version: 2, kind: 'cash', checkId: sent.checkId!, tendered: 1500 })
  const pending = await make(dayId)
  await ok(pending.pay)
  await fail(close(dayId), 'PICKUP_REVIEW')
  await ok({ ...close(dayId), carry: [pending.r.orderId] })
  const report = (await state()).days[0]!.report
  expect(report).toMatchObject({
    net: 4285,
    orders: 3,
    byService: { table: 1295, eatIn: 1495, pickup: 1495 },
  })
  await restart()
  await ok(open())
  await ok(action(dayId, pending.r.orderId, 3, 'ready'))
  await ok(action(dayId, pending.r.orderId, 4, 'collect'))
  expect((await state()).days[1]!.report).toEqual(report)
})
it('P01 007 registration rollback, open bags only, no fabricated historical deliveries', async () => {
  const day = (await ok(open())).entityId
  const a = await make(day, false)
  const paid = await ok(a.pay)
  const b = await make(day, false)
  await ok(order(day, 'eatIn'))
  await ok(order(day))
  await ok(seat(day))
  restoreQualityFixture()
  sql(
    "DROP TABLE setting_logos; DROP TABLE day_context; DELETE FROM kysely_migration WHERE name='011_quality'; DROP TABLE settings; DELETE FROM kysely_migration WHERE name='010_settings'; DROP TABLE contacts; DROP TABLE contact_store; DELETE FROM kysely_migration WHERE name='009_contacts'; DROP TABLE pickups; DELETE FROM kysely_migration WHERE name='008_pickup'; CREATE TRIGGER fault BEFORE INSERT ON kysely_migration WHEN NEW.name='008_pickup' BEGIN SELECT RAISE(ABORT,'fault'); END",
  )
  await expect(initialize(file)).rejects.toThrow()
  sql('DROP TRIGGER fault')
  await restart()
  await restart()
  expect(await ok(a.pay)).toEqual(paid)
  const s = await state()
  expect(s.orders.filter((o) => o.collection?.queued).map((o) => o.id)).toEqual([b.r.orderId])
  expect(s.orders.find((o) => o.id === a.r.orderId)?.collection).toBeNull()
})
it('P04 local minute rejects nonexistent, ambiguous and invalid dates', () => {
  for (const v of ['2026-03-08T02:30', '2026-11-01T01:25', '2026-02-30T10:30'])
    expect(resolveMinute(v, zone)).toBeNull()
  expect(resolveMinute('2026-12-28T00:15', zone)?.toISOString()).toBe('2026-12-28T05:15:00.000Z')
})
it('P02-P07 validate, create atomically, edit and remove reservation without losing source', async () => {
  const dayId = (await ok(open())).entityId
  const details = await reservation()
  const c = { ...order(dayId), reservation: details }
  await fail({ ...c, ...base(), reservation: { ...details, name: '  ' } }, 'BAD_RESERVATION')
  await fail({ ...c, ...base(), reservation: { ...details, due: '2020-01-01T12:00' } }, 'PICKUP_TIME')
  await fail({ ...c, ...base(), reservation: { ...details, due: '2099-01-01T12:00' } }, 'PICKUP_TIME')
  await fail({ ...c, ...base(), reservation: { ...details, tail: '2125550138' } }, 'INVALID')
  await fail({ ...c, ...base(), mode: 'eatIn' }, 'BAD_RESERVATION')
  sql("CREATE TRIGGER fault BEFORE UPDATE ON commands BEGIN SELECT RAISE(ABORT,'fail'); END")
  await fail(c, 'INTERNAL')
  sql('DROP TRIGGER fault')
  expect((await state()).orders).toHaveLength(0)
  const [a, b] = await Promise.all([ok(c), ok({ ...order(dayId), terminal: 'POS-02' })])
  expect(new Set([a.pickup, b.pickup])).toEqual(new Set([1, 2]))
  await restart()
  expect(await ok(c)).toEqual(a)
  await fail({ ...c, reservation: { ...details, name: '小周' } }, 'COMMAND_MISMATCH')
  const edit = {
    ...base(),
    dayId,
    orderId: a.entityId,
    kind: 'changeMode' as const,
    mode: 'toGo' as const,
    version: 1,
  }
  await ok({ ...edit, reservation: { ...details, name: '小周' } })
  await fail({ ...edit, ...base() }, 'VERSION_CONFLICT')
  await ok({ ...edit, ...base(), version: 2 })
  const s = await state()
  expect(s.orders.find((o) => o.id === a.entityId)?.collection).toMatchObject({
    name: null,
    tail: null,
    due: null,
    source: 'phone',
  })
  // Random request and entity UUIDs can themselves end in the four test digits.
  const audit = JSON.stringify(s.audit).replace(
    /\b[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\b/gi,
    '[uuid]',
  )
  expect(audit).not.toContain('0138')
})
it('P08 P10 P11 P13 P14 ready invalidation, undo, cash, cancel and non-bag guards', async () => {
  const day = (await ok(open())).entityId
  const { r, pay, first } = await make(day)
  const step = (v: number, k: 'ready' | 'undo' | 'collect') => action(day, r.orderId, v, k)
  await fail(step(2, 'collect'), 'PICKUP_BLOCKED')
  await ok(step(2, 'ready'))
  await fail(step(3, 'collect'), 'PICKUP_BLOCKED')
  await fail(step(3, 'undo'), 'REASON_REQUIRED')
  await ok({ ...step(3, 'undo'), reason: '复核' })
  await ok(step(4, 'ready'))
  const more = await ok(add({ ...r, version: 5 }))
  expect((await state()).orders[0]?.collection?.ready).toBeNull()
  await fail(step(6, 'ready'), 'UNSENT')
  await ok({ ...base(), ...r, kind: 'holdPortion', portionId: more.portionId!, version: 6 })
  await fail(step(7, 'ready'), 'UNSENT')
  await ok({ ...base(), ...r, kind: 'cancelPortion', portionId: more.portionId!, version: 7 })
  await ok(step(8, 'ready'))
  await fail({ ...pay, ...base(), version: 9, tendered: 5 }, 'INSUFFICIENT')
  await ok({ ...pay, version: 9 })
  await ok(step(10, 'collect'))
  await fail(step(11, 'collect'), 'PICKUP_BLOCKED')
  const e = await ok(order(day, 'eatIn'))
  await fail(action(day, e.entityId, 1, 'ready'), 'PICKUP_BLOCKED')
  expect((await state()).tasks[0]?.portionId).toBe(first.portionId)
})
it('P12 P14 P15 P16 P17 paid survives closing, concurrent collection once, rollback and replay', async () => {
  const day = (await ok(open())).entityId
  const { r, pay } = await make(day)
  expect((await ok(pay)).change).toBe(505)
  await fail(close(day), 'PICKUP_REVIEW')
  await ok({ ...close(day), carry: [r.orderId] })
  await restart()
  await fail(action(day, r.orderId, 3, 'collect'), 'PICKUP_BLOCKED')
  await ok(action(day, r.orderId, 3, 'ready'))
  const other = (await ok(open())).entityId
  const next = await ok(order(other))
  expect(next.pickup).toBe(1)
  const before = await state()
  expect(before.days[1]?.report?.byService?.pickup).toBe(1495)
  const c = action(day, r.orderId, 4, 'collect')
  sql("CREATE TRIGGER fault BEFORE UPDATE ON commands BEGIN SELECT RAISE(ABORT,'fail'); END")
  await fail(c, 'INTERNAL')
  sql('DROP TRIGGER fault')
  expect((await state()).orders).toEqual(before.orders)
  const both = [c, { ...c, ...base(), terminal: 'POS-02' }]
  const results = await Promise.all(both.map(post))
  expect(results.filter((x) => x.ok)).toHaveLength(1)
  const i = results.findIndex((x) => x.ok)
  await restart()
  expect(await post(both[i]!)).toEqual(results[i])
  await fail({ ...both[i]!, step: 'ready' }, 'COMMAND_MISMATCH')
  const after = await state()
  expect(
    after.audit.filter(
      (a) => a.kind === 'pickup' && a.outcome === 'success' && a.detail.includes('pickup collect'),
    ),
  ).toHaveLength(1)
  expect(after.days).toEqual(before.days)
  expect(after.tasks).toEqual(before.tasks)
  expect(after.stock).toEqual(before.stock)
  expect(after.orders.filter((o) => o.collection?.collected)).toHaveLength(1)
  expect(after.orders.find((o) => o.id === r.orderId)?.collection?.terminal).toBe(both[i]!.terminal)
})

it('P10 P11 return invalidates ready and approved cancellation removes bag', async () => {
  const day = (await ok(open())).entityId
  const { r, first } = await make(day, false)
  await ok(action(day, r.orderId, 2, 'ready'))
  const auth = { approvedBy: demoManager, reason: '测试退菜' } as const
  const remove = {
    ...base(),
    ...r,
    ...auth,
    kind: 'cancelPortion' as const,
    portionId: first.portionId!,
    version: 2,
  }
  await fail(remove, 'VERSION_CONFLICT')
  await ok({ ...remove, ...base(), version: 3 })
  expect((await state()).orders[0]?.collection?.ready).toBeNull()
  await fail(action(day, r.orderId, 4, 'ready'), 'UNSENT')
  await ok({ ...base(), ...r, ...auth, kind: 'cancelSent', version: 4 })
  expect((await state()).orders[0]?.collection?.queued).toBeNull()
  await fail(action(day, r.orderId, 5, 'collect'), 'PICKUP_BLOCKED')
  await ok(close(day))
  expect((await state()).days[0]?.report?.net).toBe(0)
})
it('P08 P16 four mutually exclusive categories, uncollected review and frozen totals', async () => {
  await autoClear()
  const dayId = (await ok(open())).entityId
  const table = (await ok(seat(dayId))).entityId
  const line = await ok(add({ dayId, orderId: table, version: 1 }))
  const walk = await ok(order(dayId))
  const eat = await ok({ ...order(dayId, 'eatIn'), code: 'C12', choices: ['egg', 'fried'] })
  const phone = await ok({ ...order(dayId), code: 'D18', reservation: await reservation() })
  for (const o of [line, walk, eat, phone]) {
    const ref = { dayId, orderId: o === line ? table : o.entityId, version: o === line ? 2 : 1 }
    const check = await ok(send(ref, o.portionId!))
    if (o === phone) await fail(close(dayId), 'UNFINISHED')
    await ok({
      ...base(),
      ...ref,
      kind: 'cash',
      version: ref.version + 1,
      checkId: check.checkId!,
      tendered: 2000,
    })
  }
  expect((await state()).orders.filter((o) => o.collection?.queued)).toHaveLength(2)
  await ok(action(dayId, walk.entityId, 3, 'ready'))
  await ok(action(dayId, walk.entityId, 4, 'collect'))
  await fail({ ...close(dayId), carry: [walk.entityId] }, 'PICKUP_REVIEW')
  await ok({ ...close(dayId), carry: [phone.entityId] })
  expect((await state()).days[0]?.report).toMatchObject({
    net: 5830,
    orders: 4,
    byService: { table: 1295, toGo: 1495, eatIn: 1445, pickup: 1595 },
  })
})

it('P10 P11 sent set awaiting replacement prevents another ready confirmation', async () => {
  const auth = { approvedBy: demoManager, reason: '演示换菜' } as const
  const dayId = (await ok(open())).entityId
  const menu = demoMenu()
  menu.cutoff = (await state()).store.cutoff
  await ok({ ...base(), kind: 'activate', revision: 1, menu, ...auth })
  const offers = (await state()).menu
  const f = offers.find((o) => o.code === 'F2')!
  const tea = offers.find((o) => o.code === 'T01')!
  const a = await ok({
    ...order(dayId),
    code: f.code,
    basis: f.basis!,
    revision: f.revision,
    choices: ['1-chicken', '1-plain', '2-chicken', '2-hot'],
  })
  const ref = { dayId, orderId: a.entityId, version: 1 }
  const b = await ok({ ...add(ref, []), code: tea.code, basis: tea.basis!, revision: tea.revision })
  await ok(send({ ...ref, version: 2 }, a.portionId!, b.portionId!))
  await ok(action(dayId, a.entityId, 3, 'ready'))
  await ok({
    ...base(),
    ...ref,
    ...auth,
    version: 4,
    kind: 'cancelPortion',
    portionId: a.portionId!,
    swap: true,
    kitchen: ['keep', 'unused'],
  })
  await fail(action(dayId, a.entityId, 5, 'ready'), 'WHOLE_SET')
  expect((await state()).orders[0]?.collection?.ready).toBeNull()
})
