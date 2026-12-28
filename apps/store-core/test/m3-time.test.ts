import { it, expect, vi, afterEach } from 'vitest'
import { demoManager, type Command } from '@dinehalo/contracts'
import { demoMenu } from '@dinehalo/pricing'
import { initialize } from '../src/platform/database.ts'
import { execute } from '../src/platform/commands.ts'
import { snapshot } from '../src/queries.ts'
import { base, file, open, seat, close, send, add } from './harness.ts'
const approval = { approvedBy: demoManager, reason: '核实午餐' } as const
const time = (t: string) => vi.setSystemTime(new Date('2026-12-' + t + 'Z'))
afterEach(() => vi.useRealTimers())
async function setup() {
  const db = await initialize(file + '.time')
  const view = () => db.transaction().execute((tx) => snapshot(tx, 'tiered'))
  async function run(c: Command, expected?: string) {
    const r = await execute(db, c, crypto.randomUUID(), 'tiered')
    if (expected) {
      expect(r).toMatchObject({ ok: false, error: { code: expected } })
      return { entityId: '' }
    }
    if (!r.ok) throw Error(r.error.code)
    return r.result
  }
  try {
    time('25T19:58:00')
    await run({ ...base(), kind: 'activate', menu: demoMenu(), revision: 1, ...approval })
    const dayId = (await run(open())).entityId
    return { db, view, run, dayId }
  } catch (e) {
    await db.destroy()
    throw e
  }
}
it.each(['normal', 'resume', 'fire'])('A08 A09 late %s scope, manual pause and replay', async (mode) => {
  const { db, view, run, dayId } = await setup()
  try {
    const orderId = (await run(seat(dayId))).entityId
    const ref = { orderId, dayId, version: 1 }
    const o = (await view()).menu[0]!
    const line = { ...add(ref, ['egg', 'fried']), revision: o.revision, basis: o.basis! }
    const id = (await run(line)).portionId!
    ref.version++
    if (mode !== 'normal') {
      await run({ ...base(), ...ref, kind: 'holdPortion', portionId: id })
      ref.version++
    }
    time('25T20:00:00')
    if (mode === 'resume') {
      await run({ ...base(), ...ref, kind: 'resumePortion', portionId: id })
      ref.version++
    }
    await run({ ...line, ...base(), version: ref.version }, 'CLOSED_WINDOW')
    const c =
      mode === 'fire'
        ? { ...base(), ...ref, kind: 'firePortion' as const, portionId: id }
        : send(ref, id)
    await run(c, 'LATE')
    expect((await view()).tasks).toHaveLength(0)
    const approved = {
      ...c,
      ...base(),
      ...approval,
      scope: JSON.stringify([dayId, orderId, ref.version, [id]]),
    }
    await run({ ...approved, ...base(), scope: 'other' }, 'LATE')
    const stop = {
      ...base(),
      kind: 'override',
      revision: 2,
      channel: 'store',
      target: 'C12',
      amount: null,
      minutes: 30,
      remove: false,
      ...approval,
    } as const
    await run(stop)
    await run(approved, 'PAUSED')
    time('25T20:30:00')
    const receipt = await run(approved)
    expect(await run(approved)).toEqual(receipt)
    expect((await view()).orders[0]?.check?.due).toBe(1445)
  } finally {
    await db.destroy()
  }
})
it('A15 A16 A20 timed overrides, zero and expired quote', async () => {
  const { db, view, run, dayId } = await setup()
  try {
    const orderId = (await run(seat(dayId))).entityId
    const temp = {
      ...base(),
      kind: 'override',
      revision: 2,
      channel: 'store',
      target: 'D12',
      amount: 1395,
      minutes: 60,
      remove: false,
      ...approval,
    } as const
    await run({ ...temp, ...base(), reason: ' ' }, 'REASON_REQUIRED')
    await run(temp)
    const o = (await view()).menu.find((o) => o.code === 'D12')!
    expect(o.base).toBe(1395)
    const line = {
      ...add({ orderId, dayId, version: 1 }, []),
      code: o.code,
      revision: o.revision,
      basis: o.basis!,
    }
    await run(line)
    time('25T20:58:00')
    expect((await view()).menu.find((o) => o.code === 'D12')?.base).toBe(1495)
    await run({ ...line, ...base(), version: 2 }, 'MENU_CHANGED')
    await run({ ...temp, ...base(), target: 'pool:general-tso', revision: 3, amount: null })
    await run({
      ...base(),
      kind: 'adjust',
      pool: 'general-tso',
      amount: 0,
      version: 1,
      mode: 'set',
      ...approval,
    })
    time('25T21:58:00')
    expect((await view()).menu.find((o) => o.code === 'D12')?.blocked).toBeTruthy()
    expect((await view()).orders[0]?.total).toBe(1395)
  } finally {
    await db.destroy()
  }
})
it('A17 same-day reopen and next day resets only daily and temporary', async () => {
  const { db, view, run, dayId } = await setup()
  try {
    for (const [pool, mode] of [
      ['general-tso', 'daily'],
      ['beef', 'temporary'],
      ['T01', 'total'],
    ] as const) {
      await run({ ...base(), kind: 'adjust', pool, amount: 5, version: 1, mode, ...approval })
      await run({ ...base(), kind: 'adjust', pool, amount: 3, version: 2, mode: 'set', ...approval })
    }
    await run(close(dayId))
    const same = await run(open())
    expect((await view()).catalog.pools.find((p) => p.id === 'general-tso')?.remaining).toBe(3)
    await run(close(same.entityId))
    time('26T19:58:00')
    const cmd = open()
    await run(cmd)
    await run(cmd)
    const { pools } = (await view()).catalog
    expect(pools.find((p) => p.id === 'general-tso')?.remaining).toBe(5)
    expect(pools.find((p) => p.id === 'T01')?.remaining).toBe(3)
    expect(pools.find((p) => p.id === 'beef')?.mode).toBe('unlimited')
  } finally {
    await db.destroy()
  }
})

it('A07 A08 A09 mixed batch checks scope, shortage, cutoff and cash', async () => {
  const { db, view, run, dayId } = await setup()
  try {
    const orderId = (await run(seat(dayId))).entityId
    const r = { orderId, dayId, version: 1 }
    const [o] = (await view()).menu
    const tea = (await view()).menu.find((t) => t.code === 'T01')!
    const lunch = { ...add(r), revision: o!.revision, basis: o!.basis! }
    const id = (await run(lunch)).portionId!
    const held = (await run({ ...lunch, ...base(), version: 2 })).portionId!
    const t = (
      await run({ ...add(r, []), version: 3, code: 'T01', revision: tea.revision, basis: tea.basis! })
    ).portionId!
    time('25T19:59:59')
    const { checkId } = await run(send({ ...r, version: 4 }, id))
    time('25T20:00:00')
    const batch = send({ ...r, version: 5 }, held, t)
    await run(batch, 'LATE')
    const scope = JSON.stringify([dayId, orderId, 5, [held, t]])
    await run({
      ...base(),
      ...r,
      version: 5,
      kind: 'editPortion',
      portionId: held,
      seatNo: null,
      choices: ['hot', 'fried'],
    })
    await run({ ...batch, ...base(), ...approval, scope }, 'VERSION_CONFLICT')
    await run({ ...batch, ...base(), version: 6, ...approval, scope }, 'LATE')
    await run({
      ...base(),
      ...approval,
      kind: 'adjust',
      mode: 'set',
      pool: 'general-tso',
      version: 2,
      amount: 0,
    })
    const retry = {
      ...batch,
      ...base(),
      version: 6,
      ...approval,
      scope: JSON.stringify([dayId, orderId, 6, [held, t]]),
    }
    await run(retry, 'STOCK_SHORTAGE')
    expect((await view()).tasks).toHaveLength(1)
    await run({
      ...base(),
      ...approval,
      kind: 'adjust',
      mode: 'add',
      pool: 'general-tso',
      version: 3,
      amount: 1,
    })
    await run(retry)
    const menu = demoMenu()
    menu.hours = '5 22:00-02:00,6 11:00-13:00,6 17:00-21:00'
    await run({ ...base(), ...approval, kind: 'activate', revision: 2, menu })
    time('26T06:59:00')
    expect((await view()).menu.find((t) => t.code === 'T01')?.blocked).toBe('')
    time('26T07:00:00')
    expect((await view()).menu.find((t) => t.code === 'T01')?.blocked).toBe('非营业时间')
    time('26T09:00:00')
    expect((await view()).days[0]?.date).toBe('2026-12-25')
    await run({ ...base(), ...r, version: 7, kind: 'cash', checkId: checkId!, tendered: 3000 })
  } finally {
    await db.destroy()
  }
})

it('Q04 Q07 counter keeps its business day after midnight and needs late approval', async () => {
  const { db, view, run, dayId } = await setup()
  try {
    const o = (await view()).menu[0]!
    const a = await run({
      ...base(),
      dayId,
      kind: 'quick',
      mode: 'toGo',
      code: o.code,
      revision: o.revision,
      basis: o.basis!,
      choices: ['egg', 'white'],
    })
    time('25T20:00:00')
    const c = send({ dayId, orderId: a.entityId, version: 1 }, a.portionId!)
    await run(c, 'LATE')
    await run({
      ...c,
      ...base(),
      ...approval,
      scope: JSON.stringify([dayId, a.entityId, 1, [a.portionId]]),
    })
    time('26T05:01:00')
    const tea = (await view()).menu.find((o) => o.code === 'T01')!
    const b = await run({
      ...base(),
      dayId,
      kind: 'quick',
      mode: 'eatIn',
      code: tea.code,
      revision: tea.revision,
      basis: tea.basis!,
      choices: [],
    })
    expect(b.pickup).toBe(2)
    expect((await view()).orders.every((o) => o.dayId === dayId)).toBe(true)
  } finally {
    await db.destroy()
  }
})
