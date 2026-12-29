import { it, expect } from 'vitest'
import { demoManager, type Command } from '@dinehalo/contracts'
import { demoMenu } from '@dinehalo/pricing'
import {
  autoClear,
  base,
  ok,
  fail,
  start,
  open,
  post,
  add,
  send,
  state,
  sql,
  restart,
  close,
  file,
} from './harness.ts'
import { initialize } from '../src/platform/database.ts'
import { restoreQualityFixture } from './quality-fixture.ts'
function quick(dayId: string, mode: 'toGo' | 'eatIn' = 'toGo', rice = 'white') {
  return {
    ...base(),
    dayId,
    kind: 'quick' as const,
    mode,
    code: 'C12',
    choices: ['egg', rice],
    revision: 1,
  }
}
async function recover(c: Command) {
  const before = await state()
  sql("CREATE TRIGGER fault BEFORE UPDATE ON commands BEGIN SELECT RAISE(ABORT,'lost'); END")
  await fail(c, 'INTERNAL')
  sql('DROP TRIGGER fault')
  const after = await state()
  for (const k of ['orders', 'tasks', 'stock', 'audit'] as const) {
    if (k === 'audit') expect(after.audit[0]?.outcome).toBe('failure')
    else expect(after[k]).toEqual(before[k])
  }
  const result = await ok(c)
  await restart()
  expect(await ok(c)).toEqual(result)
  await fail({ ...c, terminal: 'POS-02' }, 'COMMAND_MISMATCH')
  return result
}
it('Q01 upgrade a populated 006 and retry failed registration', async () => {
  await autoClear()
  const old = await start()
  const prior = await ok(add(old))
  const bill = await ok(send({ ...old, version: 2 }, prior.portionId!))
  await ok({ ...base(), ...old, version: 3, kind: 'cash', checkId: bill.checkId!, tendered: 2000 })
  await ok(close(old.dayId))
  const r = await start()
  const c = add(r)
  const first = await ok(c)
  await ok({ ...base(), ...r, kind: 'holdPortion', version: 2, portionId: first.portionId! })
  const before = await state()
  restoreQualityFixture()
  sql(
    "DROP TABLE setting_logos; DROP TABLE day_context; DELETE FROM kysely_migration WHERE name='011_quality'; DROP TABLE settings; DELETE FROM kysely_migration WHERE name='010_settings'; DROP TABLE contacts; DROP TABLE contact_store; DELETE FROM kysely_migration WHERE name='009_contacts'; DROP TABLE pickups; DELETE FROM kysely_migration WHERE name='008_pickup'; DROP TABLE quick_sessions; DROP INDEX session_day_ref; DELETE FROM kysely_migration WHERE name='007_quick'; CREATE TRIGGER fault BEFORE INSERT ON kysely_migration WHEN NEW.name='007_quick' BEGIN SELECT RAISE(ABORT,'fault'); END",
  )
  await expect(initialize(file)).rejects.toThrow()
  sql('DROP TRIGGER fault')
  await restart()
  await restart()
  expect(await state()).toEqual({
    ...before,
    // The 006 fixture predates the dining policy and headcounts.
    dining: {
      mode: 'manual',
      version: 1,
      sessions: before.dining!.sessions.map((s) => ({
        ...s,
        version: 1,
        guests: null,
        present: null,
        server: null,
        originalServer: null,
      })),
    },
    // The 006 fixture has no check versions. Its paid check starts at 1 on migration.
    orders: before.orders.map((o) => ({
      ...o,
      originalServer: null,
      server: null,
      portions: o.portions.map((p) => ({ ...p, creditedTo: null })),
      check: o.check && o.check.id === bill.checkId ? { ...o.check, version: 1 } : o.check,
    })),
    days: before.days.map((day) => (day.id === old.dayId ? { ...day, estimated: 1 } : day)),
  })
  expect(await ok(c)).toEqual(first)
  await ok(add({ ...r, version: 3 }))
})
it('Q02 Q03 Q04 Q05 Q08 Q11 Q12 Q13 no table, rollback and replay', async () => {
  await fail(quick('closed'), 'DAY_CLOSED')
  const dayId = (await ok(open())).entityId
  const c = quick(dayId)
  const first = await recover(c)
  expect(first.pickup).toBe(1)
  await fail({ ...c, mode: 'eatIn' }, 'COMMAND_MISMATCH')
  const r = { dayId, orderId: first.entityId, version: 1 }
  expect((await state()).orders[0]).toMatchObject({ tableId: null, mode: 'toGo', pickup: 1 })
  await fail({ ...add(r), seatNo: 1 }, 'INVALID_SEAT')
  await fail(close(dayId), 'UNFINISHED')
  const change = { ...base(), ...r, kind: 'changeMode', mode: 'eatIn' } as const
  await ok(change)
  await fail({ ...change, ...base() }, 'VERSION_CONFLICT')
  r.version++
  const sent = await recover(send(r, first.portionId!))
  r.version++
  await fail({ ...change, ...base(), ...r, mode: 'toGo' }, 'INVALID_STATE')
  const cash = { ...base(), ...r, kind: 'cash', checkId: sent.checkId!, tendered: 1500 } as const
  await recover(cash)
  await fail({ ...cash, ...base() }, 'VERSION_CONFLICT')
  await fail({ ...cash, tendered: 2000 }, 'COMMAND_MISMATCH')
  await ok(close(dayId))
  expect((await state()).days[0]?.report?.net).toBe(1295)
  expect((await ok(quick((await ok(open())).entityId))).pickup).toBe(1)
})
it('Q04 Q06 Q09 Q12 Q14 mixed orders reconcile without counting cancelled tickets', async () => {
  await autoClear()
  const table = await start()
  const { dayId } = table
  const a = await ok(add(table))
  const [b, d, e] = await Promise.all([
    ok(quick(dayId)),
    ok({ ...quick(dayId, 'eatIn', 'fried'), terminal: 'POS-02' }),
    ok(quick(dayId)),
  ])
  expect(new Set([b.pickup, d.pickup, e.pickup]).size).toBe(3)
  await ok({
    ...base(),
    dayId,
    orderId: e.entityId,
    version: 1,
    kind: 'cancelPortion',
    portionId: e.portionId!,
  })
  await ok({ ...base(), dayId, orderId: e.entityId, version: 2, kind: 'cancelDraft' })
  for (const [orderId, version, id] of [
    [table.orderId, 2, a.portionId!],
    [b.entityId, 1, b.portionId!],
    [d.entityId, 1, d.portionId!],
  ] as const) {
    const r = { dayId, orderId, version: Number(version) }
    const s = await ok(send(r, id))
    r.version++
    if (orderId === b.entityId) {
      const more = await ok(add(r, ['egg', 'fried']))
      r.version++
      await fail({ ...base(), ...r, kind: 'cash', checkId: s.checkId!, tendered: 3000 }, 'UNSENT')
      await ok(send(r, more.portionId!))
      r.version++
    }
    const cash = { ...base(), ...r, kind: 'cash', checkId: s.checkId!, tendered: 3000 } as const
    if (orderId === d.entityId) await fail(close(dayId), 'UNFINISHED')
    await fail({ ...cash, ...base(), tendered: 1 }, 'INSUFFICIENT')
    const paid = await ok(cash)
    if (orderId === b.entityId) expect(paid.change).toBe(260)
  }
  await ok({ ...close(dayId), carry: [b.entityId] })
  await restart()
  expect((await state()).days[0]?.report).toMatchObject({
    orders: 3,
    net: 5480,
    byService: { table: 1295, toGo: 2740, eatIn: 1445 },
  })
})
it('Q10 table and quick compete for last stock', async () => {
  const t = await start()
  const p = await ok(add(t))
  const b = await ok(quick(t.dayId))
  sql("UPDATE stock_pools SET remaining=1 WHERE id='general-tso'")
  const both = await Promise.all([
    post(send({ ...t, version: 2 }, p.portionId!)),
    post(send({ dayId: t.dayId, orderId: b.entityId, version: 1 }, b.portionId!)),
  ])
  expect(both.filter((r) => r.ok)).toHaveLength(1)
  expect((await state()).tasks).toHaveLength(1)
})
it('Q07 changed menu rejects stale service changes', async () => {
  const dayId = (await ok(open())).entityId
  const a = await ok(quick(dayId))
  const menu = demoMenu()
  menu.lunchHours = '* 00:00-24:00'
  await ok({ ...base(), kind: 'activate', revision: 1, menu, approvedBy: demoManager, reason: '测试' })
  await fail(
    { ...base(), kind: 'changeMode', mode: 'eatIn', dayId, orderId: a.entityId, version: 1 },
    'MENU_CHANGED',
  )
  expect((await state()).orders[0]?.mode).toBe('toGo')
})

it('Q03 Q04 Q08 Q09 Q13 all tables busy, edit and void, concurrent cash', async () => {
  const dayId = (await ok(open())).entityId
  for (const table of (await state()).tables)
    await ok({ ...base(), dayId, kind: 'seat', guests: 2, tableId: table.id })
  const a = await ok(quick(dayId))
  const ref = { dayId, orderId: a.entityId, version: 1 }
  const change = {
    ...base(),
    ...ref,
    kind: 'editPortion',
    seatNo: null,
    choices: ['egg', 'fried'],
    portionId: a.portionId!,
  } as const
  await ok({ ...change, choices: ['egg', 'fried'] })
  await fail(add(ref), 'VERSION_CONFLICT')
  const second = await ok(add({ ...ref, version: 2 }))
  const check = await ok(send({ ...ref, version: 3 }, a.portionId!, second.portionId!))
  const auth = { approvedBy: demoManager, reason: '柜台核对' } as const
  await ok({ ...change, ...base(), ...auth, version: 4, choices: ['hot', 'fried'] })
  await ok({
    ...base(),
    ...ref,
    ...auth,
    version: 5,
    kind: 'cancelPortion',
    portionId: second.portionId!,
  })
  const pay = {
    ...base(),
    ...ref,
    version: 6,
    kind: 'cash',
    checkId: check.checkId!,
    tendered: 1500,
  } as const
  const results = await Promise.all([post(pay), post({ ...pay, ...base(), terminal: 'POS-02' })])
  expect(results.filter((r) => r.ok)).toHaveLength(1)
  const s = await state()
  expect(s.orders.filter((o) => o.payment)).toHaveLength(1)
  expect(s.orders.filter((o) => o.tableId)).toHaveLength(8)
  expect(s.dining?.sessions).toHaveLength(8)
  expect(s.tickets).toHaveLength(2)
  expect(s.audit.filter((a) => a.kind === 'cash' && a.outcome === 'success')).toHaveLength(1)
})
it('Q06 Q07 preserve store prices through switching and tax discount', async () => {
  const menu = demoMenu()
  menu.lunchHours = '* 00:00-24:00'
  const item = menu.products.find((p) => p.code === 'C12')!
  item.tax = 825
  item.web = 1999
  item.cross = 1999
  const approval = { approvedBy: demoManager, reason: '柜台测试' } as const
  await ok({ ...base(), kind: 'activate', revision: 1, menu, ...approval })
  const dayId = (await ok(open())).entityId
  const offer = (await state()).menu.find((o) => o.code === 'C12')!
  const line = { revision: offer.revision, basis: offer.basis! }
  const first = await ok({ ...quick(dayId), ...line })
  const ref = { dayId, orderId: first.entityId, version: 1 }
  const next = await ok({ ...add(ref, ['egg', 'fried']), ...line })
  const before = (await state()).orders[0]!
  await ok({ ...base(), ...ref, version: 2, kind: 'changeMode', mode: 'eatIn' })
  expect((await state()).orders[0]).toMatchObject({
    mode: 'eatIn',
    portions: before.portions,
    pickup: first.pickup,
  })
  await ok(send({ ...ref, version: 3 }, first.portionId!, next.portionId!))
  await ok({ ...base(), ...approval, ...ref, version: 4, kind: 'discount', mode: 'fixed', value: 200 })
  expect((await state()).orders[0]!.portions.map((p) => [p.subtotal, p.tax])).toEqual([
    [1295, 99],
    [1445, 111],
  ])
})

it('Q04 Q08 Q10 cancelled number is retired and a rejected batch leaves other pools intact', async () => {
  const t = await start()
  const a = await ok(quick(t.dayId))
  const ref = { dayId: t.dayId, orderId: a.entityId, version: 1 }
  await ok({ ...base(), ...ref, kind: 'cancelPortion', portionId: a.portionId! })
  await ok({ ...base(), ...ref, version: 2, kind: 'cancelDraft' })
  const b = await ok(quick(t.dayId))
  expect(b.pickup).toBe(2)
  sql("UPDATE stock_pools SET remaining=1 WHERE id='general-tso'")
  const p = await ok(add(t))
  const r = { ...ref, orderId: b.entityId }
  const tea = await ok({ ...add(r, []), code: 'T01' })
  await ok(send({ ...t, version: 2 }, p.portionId!))
  const before = await state()
  await fail(send({ ...r, version: 2 }, tea.portionId!, b.portionId!), 'STOCK_SHORTAGE')
  const after = await state()
  expect(after.stock).toEqual(before.stock)
  expect(after.tasks).toEqual(before.tasks)
  expect(after.orders).toEqual(before.orders)
})
