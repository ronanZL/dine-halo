import { expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { demoManager, type SplitBill, type State } from '@dinehalo/contracts'
import { demoMenu } from '@dinehalo/pricing'
import {
  add,
  base,
  fail,
  file,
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

type Draft = { id?: string; name?: string; portionIds: string[] }
const draft = ({ id, name, portionIds }: SplitBill): Draft => ({ id, name, portionIds })
const plan = async () => (await state()).splits![0]!
async function live(r: Ref) {
  const o = (await state()).orders.find((o) => o.id === r.orderId)!
  return { ...r, version: o.version }
}
const targets = (refs: Ref[]) => refs.map(({ orderId, version }) => ({ orderId, version }))
const save = (refs: Ref[], bills: Draft[], confirm = false) => ({
  ...base(),
  dayId: refs[0]!.dayId,
  kind: 'saveSplit' as const,
  targets: targets(refs),
  bills,
  confirm,
})
const reset = (...refs: Ref[]) => ({
  ...base(),
  dayId: refs[0]!.dayId,
  kind: 'resetSplit' as const,
  targets: targets(refs),
})
async function cash(r: Ref) {
  const s = await state()
  const o = s.orders.find((o) => o.id === r.orderId)!
  return { ...base(), ...r, kind: 'cash' as const, checkId: o.check!.id, tendered: o.check!.due }
}
async function sendOne(r: Ref, seatNo?: number, rice = 'white') {
  const current = await live(r)
  const portionId = (await ok({ ...add(current, ['egg', rice]), ...(seatNo ? { seatNo } : {}) }))
    .portionId!
  await ok(send({ ...current, version: current.version + 1 }, portionId))
  return portionId
}
async function other(r: Ref) {
  const orderId = (await ok({ ...seat(r.dayId), tableId: 'A08', actor: demoManager })).entityId
  return { ...r, orderId, version: 1 }
}
async function unchanged(before: State) {
  const now = await state()
  for (const k of ['orders', 'tasks', 'tickets', 'stock', 'dining', 'splits'] as const)
    expect(now[k]).toEqual(before[k])
}
const mode = (next: 'seat' | 'table') => ({
  ...base(),
  kind: 'splitMode' as const,
  mode: next,
  previous: next === 'seat' ? ('table' as const) : ('seat' as const),
})

it('B02 reprices a saved bill after a sent change and excludes a cancelled portion before reconfirmation', async () => {
  const a = await start()
  const x = await sendOne(a, 1),
    y = await sendOne(a, 2)
  await ok(save([await live(a)], [{ name: 'Family', portionIds: [x, y] }], true))
  const first = (await plan()).bills[0]!
  await ok({
    ...base(),
    ...(await live(a)),
    kind: 'editPortion',
    portionId: x,
    choices: ['egg', 'fried'],
    seatNo: 1,
    reason: 'change',
  })
  expect(await plan()).toMatchObject({ confirmed: false, bills: [{ id: first.id, total: 2740 }] })
  await fail(await cash(await live(a)), 'SPLIT_INCOMPLETE')
  await ok({ ...base(), ...(await live(a)), kind: 'cancelPortion', portionId: y, reason: 'return' })
  expect(await plan()).toMatchObject({
    confirmed: false,
    bills: [{ id: first.id, total: 1445, portionIds: [x] }],
  })
  await ok(save([await live(a)], [{ id: first.id, portionIds: [x] }], true))
  expect((await plan()).bills[0]!.name).toBe('Family')
  await ok(await cash(await live(a)))
  expect((await state()).splits).toEqual([])
})

it('B09 assigns by the first dispatch mode, not by batch, and retains the original reset structure', async () => {
  const r = await start()
  expect((await state()).splitMode).toBe('table')
  await sendOne(r, 1)
  const change = mode('seat')
  const result = await ok(change)
  await fail({ ...change, ...base() }, 'VERSION_CONFLICT')
  await sendOne(r, 2)
  expect((await state()).splits).toEqual([])
  const b = await other(r)
  const x = await sendOne(b, 1)
  const first = (await plan()).bills[0]!
  const y = await sendOne(b, 2)
  await ok(mode('table'))
  await restart()
  expect(await ok(change)).toEqual(result)
  const z = await sendOne(b, 1)
  const shared = await sendOne(b)
  const bySeat = await plan()
  expect(bySeat.confirmed).toBe(true)
  expect(bySeat.bills).toHaveLength(3)
  expect(bySeat.bills.find((v) => v.id === first.id)).toMatchObject({
    number: first.number,
    portionIds: expect.arrayContaining([x, z]),
    name: '座位 1',
    total: 2590,
  })
  await ok(save([await live(b)], [{ portionIds: [x, y, z, shared] }], true))
  await ok(reset(await live(b)))
  const restored = await plan()
  expect(restored.bills.map((v) => v.portionIds.toSorted())).toEqual(
    expect.arrayContaining([[x, z].sort(), [y], [shared]]),
  )
  expect(restored.bills.find((b) => b.name === '共享')?.portionIds).toEqual([shared])
  expect(restored.confirmed).toBe(true)
})

it('B01 B02 B10 B14 B15 moves one exact meal, retains identifiers and rejects forged or duplicate assignments', async () => {
  const r = await start()
  const white = await sendOne(r, 1),
    fried = await sendOne(r, 2, 'fried')
  const b = await other(r)
  const foreign = await sendOne(b, 1)
  const before = await state()
  const cmd = save([await live(r)], [{ name: 'First', portionIds: [white] }, { portionIds: [fried] }])
  await ok(cmd)
  const initial = await plan()
  expect(initial).toMatchObject({
    confirmed: false,
    unassigned: [],
    bills: [
      {
        name: 'First',
        total: 1295,
        subtotal: 1295,
        discount: 0,
        tax: 0,
        sourceCheckIds: [before.orders.find((o) => o.id === r.orderId)!.check!.id],
      },
      { total: 1445 },
    ],
  })
  const current = await live(r)
  expect(current.version).toBe(cmd.targets[0]!.version + 1)
  await fail(await cash(current), 'SPLIT_INCOMPLETE')
  const saved = await state()
  for (const bills of [
    [{ portionIds: [white, white] }],
    [{ portionIds: [white] }, { portionIds: [white] }],
    [{ portionIds: [foreign] }],
    [{ id: 'invented', portionIds: [fried] }],
    [draft(initial.bills[0]!), { ...draft(initial.bills[0]!), portionIds: [fried] }],
  ])
    await fail(save([current], bills), 'INVALID_SPLIT')
  await fail(save([current], [{ portionIds: [white] }], true), 'SPLIT_INCOMPLETE')
  await fail({ ...cmd, ...base() }, 'VERSION_CONFLICT')
  await unchanged(saved)
  const [one, two] = initial.bills.map(draft)
  const moved = [
    { ...one, name: 'Family', portionIds: [white, fried] },
    { ...two, portionIds: [] },
  ]
  await fail(save([current], moved, true), 'SPLIT_INCOMPLETE')
  await ok(save([current], moved))
  const next = await plan()
  expect(next.bills[0]).toMatchObject({
    id: one!.id,
    number: initial.bills[0]!.number,
    name: 'Family',
    total: 2740,
  })
  expect(next.bills[1]!.total).toBe(0)
  const { sessionId, version, orderVersion } = (await state()).dining!.sessions.find(
    (t) => t.orderId === r.orderId,
  )!
  await ok({
    ...base(),
    dayId: r.dayId,
    kind: 'moveTable',
    tableId: 'A06',
    sessionId,
    version,
    orderVersion,
  })
  await restart()
  expect(await plan()).toEqual(next)
  await ok(save([await live(r)], [moved[0]!], true))
  expect((await plan()).bills).toHaveLength(1)
  await ok(reset(await live(r)))
  const after = await state()
  expect(after.splits).toEqual([])
  expect(after.tasks).toEqual(before.tasks)
  expect(after.stock).toEqual(before.stock)
  expect(after.orders.find((o) => o.id === r.orderId)?.portions).toEqual(
    before.orders.find((o) => o.id === r.orderId)?.portions,
  )
})

it('B13 F02 recovers $65 allocated and $60 pending through handoff, lost response and restart', async () => {
  const r = await start()
  const menu = demoMenu()
  const rows = [
    ['D12', 6500],
    ['D18', 4800],
    ['T01', 1200],
  ] as const
  for (const [code, value] of rows) menu.products.find((p) => p.code === code)!.base = value
  await ok({ ...base(), kind: 'activate', revision: 1, menu, approvedBy: demoManager, reason: 'B13' })
  const offers = (await state()).menu
  const ids: string[] = []
  for (const [code] of rows) {
    const o = offers.find((p) => p.code === code)!
    ids.push(
      (
        await ok({
          ...add(await live(r), []),
          code,
          revision: o.revision,
          ...(o.basis ? { basis: o.basis } : {}),
        })
      ).portionId!,
    )
  }
  await ok(send(await live(r), ...ids))
  const cmd = save([await live(r)], [{ portionIds: [ids[0]!] }])
  const result = await ok(cmd)
  const saved = await plan()
  expect(saved.bills[0]!.total).toBe(6500)
  expect(saved.unassigned.toSorted()).toEqual(ids.slice(1).sort())
  const { sessionId, version, orderVersion } = (await state()).dining!.sessions[0]!
  await ok({
    ...base(),
    kind: 'handoff',
    dayId: r.dayId,
    targets: [{ sessionId, version, orderVersion }],
    policyVersion: 1,
    server: demoManager,
  })
  await restart()
  expect(await ok(cmd)).toEqual(result)
  await fail({ ...cmd, bills: [{ portionIds: [ids[1]!] }] }, 'COMMAND_MISMATCH')
  expect(await plan()).toEqual(saved)
  expect(
    (await state()).audit.filter((a) => a.commandId === cmd.commandId && a.outcome === 'success'),
  ).toHaveLength(1)
  const current = await live(r)
  const pay = await cash(current)
  expect(pay.tendered).toBe(12500)
  await fail(pay, 'SPLIT_INCOMPLETE')
  await fail(save([current], saved.bills.map(draft), true), 'SPLIT_INCOMPLETE')
  await ok(save([current], [...saved.bills.map(draft), { portionIds: ids.slice(1) }], true))
  expect((await plan()).bills.map((b) => b.total)).toEqual([6500, 6000])
  await fail({ ...pay, ...base() }, 'VERSION_CONFLICT')
  const final = await cash(await live(r))
  const paid = await ok(final)
  await restart()
  expect(await ok(final)).toEqual(paid)
  expect((await state()).orders[0]!.payment).toMatchObject({ paid: 12500 })
})

it('B11 B12 F02 combines independent $125 and $80 checks, undoes and flags a new $5 dispatch', async () => {
  const a = await start()
  const b = await other(a)
  const menu = demoMenu()
  for (const [code, amount] of [
    ['D12', 12500],
    ['D18', 8000],
    ['T01', 500],
  ] as const)
    menu.products.find((p) => p.code === code)!.base = amount
  await ok({ ...base(), kind: 'activate', menu, revision: 1, reason: 'B11', approvedBy: demoManager })
  const offers = (await state()).menu
  async function order(r: Ref, code: string) {
    const offer = offers.find((o) => o.code === code)!
    const id = (
      await ok({
        ...add(await live(r), []),
        code,
        revision: offer.revision,
        ...(offer.basis ? { basis: offer.basis } : {}),
      })
    ).portionId!
    await ok(send(await live(r), id))
    return id
  }
  const x = await order(a, 'D12'),
    y = await order(b, 'D18')
  const before = await state()
  const both = () => Promise.all([live(a), live(b)])
  const common = [{ name: 'Together', portionIds: [x, y] }]
  await ok(save(await both(), common, true))
  const linked = await plan()
  expect(linked.bills).toMatchObject([{ total: 20500 }])
  expect(linked.bills[0]!.sourceCheckIds.toSorted()).toEqual(
    before.orders.map((o) => o.check!.id).sort(),
  )
  await fail(reset(await live(a)), 'SPLIT_LINKED')
  await fail(save([await live(b)], [{ portionIds: [y] }], true), 'SPLIT_LINKED')
  for (const r of await both()) await fail(await cash(r), 'SPLIT_LINKED')
  await ok(reset(...(await both())))
  const independent = await state()
  expect(independent.splits).toEqual([])
  expect(independent.orders.map((o) => o.check)).toEqual(before.orders.map((o) => o.check))
  expect(independent.tasks).toEqual(before.tasks)
  expect(independent.dining!.sessions.map((t) => [t.tableId, t.guests, t.server])).toEqual(
    before.dining!.sessions.map((t) => [t.tableId, t.guests, t.server]),
  )
  const cmd = save(await both(), common, true)
  const receipt = await ok(cmd)
  const prior = await plan()
  await restart()
  expect(await ok(cmd)).toEqual(receipt)
  const stale = save(await both(), prior.bills.map(draft), true)
  const tea = await order(b, 'T01')
  await fail(stale, 'VERSION_CONFLICT')
  const progress = await plan()
  expect(progress).toMatchObject({
    id: prior.id,
    confirmed: false,
    bills: prior.bills,
    unassigned: [tea],
  })
  await ok(save(await both(), [...progress.bills.map(draft), { name: 'Tea', portionIds: [tea] }], true))
  expect((await plan()).bills.map((v) => v.total)).toEqual([20500, 500])
  expect((await state()).groups).toEqual([])
})

it('T11 a real cross-table split blocks separation until both original checks are restored', async () => {
  const a = await start(),
    b = await other(a)
  const ids = [await sendOne(a, 1), await sendOne(b, 1)]
  async function rows() {
    return (await state()).dining!.sessions.map(({ sessionId, version, orderVersion }) => ({
      sessionId,
      version,
      orderVersion,
    }))
  }
  await ok({ ...base(), dayId: a.dayId, kind: 'mergeTables', targets: await rows() })
  await ok(save([await live(a), await live(b)], [{ portionIds: ids }], true))
  await restart()
  const group = (await state()).groups![0]!
  expect(group.blockers.length).toBeGreaterThan(0)
  const separate = async () => ({
    ...base(),
    dayId: a.dayId,
    kind: 'unmergeTables' as const,
    groupId: group.id,
    targets: await rows(),
  })
  await fail(await separate(), 'GROUP_BLOCKED')
  await ok(reset(await live(a), await live(b)))
  await ok(await separate())
  expect((await state()).orders.map((o) => o.check!.due)).toEqual([1295, 1295])
})

it('B02 B03 B15 rejects quick orders, unsent work and paid history even in a multi-order draft', async () => {
  const a = await start(),
    b = await other(a)
  const first = await sendOne(a, 1)
  await ok(await cash(await live(a)))
  const second = await sendOne(b, 2)
  const held = (await ok(add(await live(b)))).portionId!
  await ok({ ...base(), ...(await live(b)), kind: 'holdPortion', portionId: held })
  const q = await ok({
    ...base(),
    kind: 'quick',
    dayId: a.dayId,
    mode: 'toGo',
    code: 'T01',
    choices: [],
    revision: 1,
  })
  const quick = { ...a, orderId: q.entityId }
  await ok(send(quick, q.portionId!))
  const before = await state()
  await fail(save([await live(quick)], [{ portionIds: [q.portionId!] }]), 'INVALID_SPLIT')
  await fail(save([await live(a), await live(b)], [{ portionIds: [first, second] }]), 'INVALID_SPLIT')
  await fail(save([await live(b)], [{ portionIds: [second, held] }]), 'INVALID_SPLIT')
  await unchanged(before)
  await ok(save([await live(b)], []))
  expect(await plan()).toMatchObject({ confirmed: false, unassigned: [second] })
  await ok(reset(await live(b)))
  expect((await state()).orders.find((o) => o.id === a.orderId)).toEqual(
    before.orders.find((o) => o.id === a.orderId),
  )
})

it('B03 B15 preserves a paid bill in the same visit through repeated splits, merge, reset and restart', async () => {
  const a = await start()
  const sold = await sendOne(a, 1)
  await ok(save([await live(a)], [{ name: 'Paid', portionIds: [sold] }], true))
  const locked = (await plan()).bills[0]!
  await ok(await cash(await live(a)))
  const paid = await state()
  const { sessionId, version } = paid.dining!.sessions[0]!
  const next = await ok({ ...base(), dayId: a.dayId, kind: 'continueDining', sessionId, version })
  const r = { ...a, orderId: next.entityId }
  const x = await sendOne(r, 1),
    y = await sendOne(r, 2)
  await ok(save([await live(r)], [{ portionIds: [x] }, { portionIds: [y] }], true))
  const two = (await plan()).bills
  const combined = { ...draft(two[0]!), portionIds: [x, y] }
  await ok(save([await live(r)], [combined], true))
  expect((await plan()).bills).toMatchObject([{ total: 2590, id: combined.id }])
  const before = await state()
  await fail(save([await live(r)], [{ ...combined, id: locked.id }], true), 'INVALID_SPLIT')
  await fail(save([await live(r)], [{ ...combined, portionIds: [x, y, sold] }], true), 'INVALID_SPLIT')
  await unchanged(before)
  await ok(reset(await live(r)))
  await restart()
  const after = await state()
  expect(after.splits).toEqual([])
  expect(after.orders.find((o) => o.id === a.orderId)).toEqual(paid.orders[0])
  expect(after.dining!.sessions).toMatchObject([{ sessionId, paid: 1295, orderId: r.orderId }])
  expect(after.orders.find((o) => o.id === r.orderId)?.check?.due).toBe(2590)
})

function revisions() {
  const db = new Database(file, { readonly: true })
  try {
    return ['split_bills', 'split_plans', 'split_orders'].map((t) =>
      db.prepare('SELECT * FROM ' + t + ' ORDER BY rowid').all(),
    )
  } finally {
    db.close()
  }
}

it('F03 rolls back a second link and receipt failure with no half-plan or audit success', async () => {
  const a = await start(),
    b = await other(a)
  const x = await sendOne(a, 1),
    y = await sendOne(b, 1)
  await ok(save([await live(a)], [{ portionIds: [x] }]))
  await ok(save([await live(b)], [{ portionIds: [y] }]))
  const before = await state()
  const original = revisions()
  const cmd = save([await live(a), await live(b)], [{ portionIds: [x, y] }], true)
  for (const trigger of [
    'BEFORE UPDATE ON commands',
    'BEFORE UPDATE ON split_orders WHEN EXISTS(SELECT 1 FROM split_orders WHERE plan_id=NEW.plan_id AND version=NEW.version)',
  ]) {
    sql('CREATE TRIGGER fault ' + trigger + " BEGIN SELECT RAISE(ABORT,'fault'); END")
    await fail(cmd, 'INTERNAL')
    sql('DROP TRIGGER fault')
    await restart()
    await unchanged(before)
    expect(revisions()).toEqual(original)
    const audits = (await state()).audit.filter((a) => a.commandId === cmd.commandId)
    expect(audits.length).toBeGreaterThan(0)
    expect(audits.every((a) => a.outcome === 'failure')).toBe(true)
  }
  await ok(cmd)
  expect((await state()).splits).toHaveLength(1)
  expect((await plan()).bills[0]!.total).toBe(2590)
})

for (const saveFirst of [true, false])
  it('F01 cash and draft cannot both commit on one version, saveFirst=' + saveFirst, async () => {
    const r = await start()
    const id = await sendOne(r, 1)
    const current = await live(r)
    const draft = save([current], [{ portionIds: [id] }])
    const pay = { ...(await cash(current)), terminal: 'POS-02' }
    const [winner, loser] = await Promise.all(
      saveFirst ? [post(draft), post(pay)] : [post(pay), post(draft)],
    )
    expect(winner.ok).toBe(true)
    expect(loser).toMatchObject({ ok: false, error: { code: 'VERSION_CONFLICT' } })
    await restart()
    const now = await state()
    expect(now.splits).toHaveLength(saveFirst ? 1 : 0)
    expect(now.orders[0]!.payment?.paid ?? 0).toBe(saveFirst ? 0 : 1295)
  })
