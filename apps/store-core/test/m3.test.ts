import { expect, it } from 'vitest'
import { demoManager, type Command } from '@dinehalo/contracts'
import { demoMenu } from '@dinehalo/pricing'
import {
  autoClear,
  post,
  base,
  ok,
  fail,
  start,
  state,
  send,
  sql,
  restart,
  add,
  close,
} from './harness.ts'
const approval = { approvedBy: demoManager, reason: '厨房核实' } as const
function activate() {
  const menu = demoMenu()
  menu.lunchHours = '* 00:00-24:00'
  return { ...base(), kind: 'activate', revision: 1, menu, ...approval } as const
}
async function recover(c: Command) {
  const before = await state()
  sql("CREATE TRIGGER fault BEFORE UPDATE ON commands BEGIN SELECT RAISE(ABORT,'lost'); END")
  await fail(c, 'INTERNAL')
  sql('DROP TRIGGER fault')
  const after = await state()
  for (const k of ['stock', 'tasks', 'orders', 'tickets', 'catalog'] as const)
    expect(after[k]).toEqual(before[k])
  expect(after.audit[0]?.outcome).toBe('failure')
  const result = await ok(c)
  await restart()
  expect(await ok(c)).toEqual(result)
  await fail({ ...c, terminal: 'POS-02' }, 'COMMAND_MISMATCH')
  return result
}
it('A02 A05 A10 A24 A25 version conflict, original offer and atomic activation', async () => {
  const r = await start()
  const id = (await ok(add(r))).portionId!
  const c = activate()
  c.menu.products.find((p) => p.code === 'C12')!.base = 1395
  c.menu.fried = 200
  const invalid = structuredClone(c)
  invalid.menu.products.push(invalid.menu.products[0]!)
  await fail(invalid, 'INVALID_MENU')
  await recover({ ...c, ...base() })
  await fail({ ...c, ...base() }, 'MENU_CHANGED')
  await fail(add({ ...r, version: 2 }), 'MENU_CHANGED')
  await ok({
    ...base(),
    ...r,
    version: 2,
    kind: 'editPortion',
    seatNo: null,
    portionId: id,
    choices: ['egg', 'fried'],
  })
  const o = (await state()).menu.find((o) => o.code === 'C12')!
  await ok({ ...add({ ...r, version: 3 }, ['egg', 'fried']), revision: o.revision, basis: o.basis! })
  expect((await state()).orders[0]?.total).toBe(3040)
})
it('A11-A12 A18-A19 A25 isolated positions, stock and reversal', async () => {
  const r = await start()
  await ok(activate())
  const offer = (await state()).menu.find((o) => o.code === 'F2')!
  const choices = ['1-chicken', '1-plain', '2-chicken', '2-hot']
  const id = (
    await ok({ ...add(r, choices), code: 'F2', revision: offer.revision, basis: offer.basis! })
  ).portionId!
  const adjust = {
    ...base(),
    ...approval,
    kind: 'adjust',
    pool: 'general-tso',
    version: 1,
    mode: 'total',
    amount: 1,
  } as const
  await recover(adjust)
  const cmd = send({ ...r, version: 2 }, id)
  await fail(cmd, 'STOCK_SHORTAGE')
  await ok({ ...adjust, ...base(), mode: 'add', version: 2 })
  await recover(cmd)
  const edit = {
    ...base(),
    ...r,
    version: 3,
    ...approval,
    kind: 'editPortion',
    portionId: id,
    seatNo: null,
  } as const
  await fail({ ...edit, choices: ['1-chicken', '1-plain', '2-beef', '2-hot'] }, 'WHOLE_SET')
  await ok({ ...edit, ...base(), choices: [...choices.slice(0, 3), '2-plain'] })
  await fail({ ...adjust, ...base(), version: 3 }, 'VERSION_CONFLICT')
  await recover({
    ...base(),
    ...r,
    version: 4,
    kind: 'cancelPortion',
    portionId: id,
    ...approval,
    kitchen: ['unused', 'unused'],
    restock: { unprepared: true, ...approval },
  })
  expect((await state()).stock.find((s) => s.code === 'C12')?.remaining).toBe(2)
})
it('A21-A23 A25 verifies cash, exact portions, discount lock and report', async () => {
  await autoClear()
  const r = await start()
  const c = activate()
  c.menu.products.find((p) => p.code === 'C12')!.tax = 825
  await ok(c)
  const o = (await state()).menu.find((o) => o.code === 'C12')!
  const line = { revision: o.revision, basis: o.basis! }
  const a = (await ok({ ...add(r), ...line })).portionId!
  const b = (await ok({ ...add({ ...r, version: 2 }, ['egg', 'fried']), ...line })).portionId!
  const discount = {
    ...base(),
    ...r,
    kind: 'discount',
    mode: 'fixed',
    value: 200,
    ...approval,
    version: 3,
  } as const
  await fail(discount, 'UNSENT')
  const { checkId } = await ok(send({ ...r, version: 3 }, a, b))
  await recover({ ...discount, ...base(), version: 4 })
  await fail({ ...add({ ...r, version: 5 }), ...line }, 'DISCOUNT_LOCK')
  expect((await state()).orders[0]?.portions.map((p) => [p.discount, p.tax])).toEqual([
    [95, 99],
    [105, 111],
  ])
  const payment = await ok({
    ...base(),
    ...r,
    version: 5,
    kind: 'cash',
    checkId: checkId!,
    tendered: 3000,
  })
  expect(payment.change).toBe(250)
  await ok(close(r.dayId))
  expect((await state()).days[0]?.report).toMatchObject({
    gross: 2740,
    discount: 200,
    subtotal: 2540,
    tax: 210,
    due: 2750,
  })
})
it('A12 A13 partially prepared swap survives restart and reuses only the proved position', async () => {
  const r = await start()
  await ok(activate())
  const o = (await state()).menu.find((o) => o.code === 'F2')!
  const pair = {
    ...add(r, ['1-chicken', '1-plain', '2-chicken', '2-hot']),
    revision: o.revision,
    basis: o.basis!,
    code: o.code,
  }
  const id = (await ok(pair)).portionId!
  await ok(send({ ...r, version: 2 }, id))
  const cancel = {
    ...base(),
    ...r,
    version: 3,
    kind: 'cancelPortion',
    portionId: id,
    swap: true,
    ...approval,
  } as const
  await fail(cancel, 'NOT_UNPREPARED')
  await fail(
    { ...cancel, ...base(), kitchen: ['keep', 'unused'], restock: { unprepared: true, ...approval } },
    'NOT_UNPREPARED',
  )
  await ok({ ...cancel, ...base(), kitchen: ['keep', 'unused'] })
  await restart()
  expect((await state()).catalog.swaps[0]?.replacement).toBeNull()
  const retry = {
    ...pair,
    ...base(),
    version: 4,
    replaces: id,
    choices: ['1-chicken', '1-plain', '2-beef', '2-hot'],
  }
  await fail({ ...retry, ...base(), choices: ['1-chicken', '1-hot', '2-beef', '2-hot'] }, 'WHOLE_SET')
  const replacement = (await ok(retry)).portionId!
  await fail({ ...retry, ...base(), version: 5 }, 'WHOLE_SET')
  expect((await state()).tasks).toHaveLength(1)
  await ok(send({ ...r, version: 5 }, replacement))
  const view = await state()
  expect(view.tasks[1]?.snapshot.keep).toEqual([1])
  expect(view.catalog.pools.find((p) => p.id === 'general-tso')?.remaining).toBe(18)
  expect(view.catalog.pools.find((p) => p.id === 'beef')?.remaining).toBe(19)
  expect(view.orders[0]?.check?.due).toBe(3400)
})
it('A14 A15 no silent paid default, pauses survive activation and remain independent', async () => {
  const c = activate()
  c.menu.products.find((p) => p.code === 'F2')!.distinct = true
  await ok(c)
  const pause = async (target: string, remove = false) =>
    ok({
      ...base(),
      ...approval,
      kind: 'override',
      revision: (await state()).catalog.revision,
      target,
      amount: null,
      channel: 'all',
      minutes: 0,
      remove,
    })
  await pause('option:white')
  await pause('option:egg')
  expect((await state()).menu[0]?.groups[1]?.defaultId).toBeUndefined()
  await pause('option:hot')
  await pause('option:wonton')
  expect((await state()).menu[0]?.blocked).toContain('汤品')
  await pause('option:egg', true)
  await pause('pool:general-tso')
  await pause('C12')
  await ok({ ...c, ...base(), revision: (await state()).catalog.revision })
  expect((await state()).menu.find((o) => o.code === 'F2')?.blocked).toBeTruthy()
  await pause('pool:general-tso', true)
  const menu = (await state()).menu
  expect(menu.find((o) => o.code === 'D12')?.blocked).toBe('')
  expect(menu[0]?.blocked).toBeTruthy()
})
it('A21 A23 single percent reprices on edit, excludes whole and can be removed', async () => {
  const r = await start()
  const c = activate()
  c.menu.products[0]!.tax = 825
  await ok(c)
  const o = (await state()).menu[0]!
  const id = (await ok({ ...add(r), revision: o.revision, basis: o.basis! })).portionId!
  await ok(send({ ...r, version: 2 }, id))
  const deal = {
    ...base(),
    ...r,
    version: 3,
    kind: 'discount',
    mode: 'percent',
    value: 1000,
    ...approval,
  } as const
  await ok({ ...deal, portionId: id })
  expect((await state()).orders[0]?.check?.due).toBe(1261)
  await fail({ ...deal, ...base(), version: 4 }, 'DISCOUNT_LOCK')
  await ok({
    ...base(),
    ...r,
    version: 4,
    kind: 'editPortion',
    ...approval,
    portionId: id,
    seatNo: null,
    choices: ['egg', 'fried'],
  })
  expect((await state()).orders[0]?.portions[0]?.discount).toBe(145)
  await ok({ ...deal, ...base(), portionId: id, version: 5, mode: 'remove' })
  expect((await state()).orders[0]?.check?.due).toBe(1564)
})

it('A24 durable draft, atomic activation and racing editors', async () => {
  const c = activate()
  const save = { ...c, kind: 'saveMenu' as const, draftVersion: 0 }
  await ok(save)
  await restart()
  expect((await state()).menu.some((o) => o.code === 'F2')).toBe(false)
  expect((await state()).catalog.draft?.menu).toEqual(c.menu)
  await fail({ ...save, ...base() }, 'MENU_CHANGED')
  await fail({ ...c, ...base() }, 'MENU_CHANGED')
  await ok({ ...c, ...base(), draftVersion: 1 })
  expect((await state()).catalog.draft).toBeNull()
})

it('A03 A05 A18 forged paths, mixed pools, rollback and last serving', async () => {
  const r = await start()
  await ok(activate())
  const view = await state()
  const f = view.menu.find((o) => o.code === 'F2')!
  const c = view.menu[0]!
  const lunch = { ...add(r), revision: c.revision, basis: c.basis! }
  for (const choices of [['egg'], ['egg', 'hot'], ['white', 'white'], ['egg', 'missing']])
    await fail({ ...lunch, ...base(), choices }, 'INVALID_CHOICES')
  await fail(
    { ...lunch, ...base(), paths: [{ group: 'soup', option: 'white', position: 1, quantity: 1 }] },
    'INVALID_CHOICES',
  )
  const family = {
    ...add(r, ['1-chicken', '1-plain', '2-beef', '2-hot']),
    code: f.code,
    revision: f.revision,
    basis: f.basis!,
  }
  const id = (await ok(family)).portionId!
  const set = {
    ...base(),
    ...approval,
    kind: 'adjust',
    pool: 'beef',
    mode: 'set',
    amount: 0,
    version: 1,
  } as const
  await ok(set)
  await fail(send({ ...r, version: 2 }, id), 'STOCK_SHORTAGE')
  expect((await state()).catalog.pools.find((p) => p.id === 'general-tso')?.remaining).toBe(20)
  await ok({ ...set, ...base(), amount: 1, version: 2 })
  const other = (await ok({ ...base(), kind: 'seat', guests: 2, dayId: r.dayId, tableId: 'A04' }))
    .entityId
  const second = (await ok({ ...family, ...base(), orderId: other })).portionId!
  const results = await Promise.all([
    post(send({ ...r, version: 2 }, id)),
    post({ ...send({ ...r, orderId: other, version: 2 }, second), terminal: 'POS-02' }),
  ])
  expect(results.filter((r) => r.ok)).toHaveLength(1)
  expect((await state()).tasks).toHaveLength(1)
})

it('A18 A19 shared pool conversion and return per original unit', async () => {
  const c = activate()
  c.menu.products[0]!.units = 2
  await ok(c)
  const r = await start()
  const o = (await state()).menu[0]!
  const id = (await ok({ ...add(r), revision: o.revision, basis: o.basis! })).portionId!
  const edit = activate()
  await fail({ ...edit, revision: 2 }, 'UNSENT')
  await ok(send({ ...r, version: 2 }, id))
  expect((await state()).stock.find((p) => p.code === 'D12')?.remaining).toBe(18)
  await ok({
    ...base(),
    ...r,
    version: 3,
    kind: 'cancelPortion',
    portionId: id,
    ...approval,
    restock: { ...approval, unprepared: true },
  })
  expect((await state()).tickets[0]?.restock?.quantity).toBe(2)
  expect((await state()).stock.find((p) => p.code === 'D12')?.remaining).toBe(20)
})
