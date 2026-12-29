import Database from 'better-sqlite3'
import { it, expect } from 'vitest'
import type { ApprovalMode } from '@dinehalo/contracts'
import {
  autoClear,
  start,
  file,
  base,
  state,
  ok,
  fail,
  post,
  add,
  send,
  sql,
  restart,
  close,
  seat,
  type Ref,
} from './harness.ts'

const manager = { approvedBy: 'Demo Chen' } as const
const restock = { unprepared: true, reason: '厨房确认未做', ...manager } as const
const edit = (r: Ref, portionId: string, choices: string[]) => ({
  ...base(),
  ...r,
  kind: 'editPortion' as const,
  portionId,
  seatNo: 1,
  choices,
  reason: '换配菜',
})
const cancel = (r: Ref, portionId: string) => ({
  ...base(),
  ...r,
  kind: 'cancelPortion' as const,
  portionId,
  reason: '客人取消',
})
async function setup(mode: ApprovalMode = 'relaxed') {
  if (mode !== 'relaxed') await restart(undefined, mode)
  const r = await start()
  const id = (await ok(add(r))).portionId!
  const bill = (await ok(send({ ...r, version: 2 }, id))).checkId!
  return { r: { ...r, version: 3 }, id, bill }
}
const stock = async () => (await state()).stock.find((s) => s.code === 'D12')!.remaining
it.each(['relaxed', 'tiered', 'strict'] as const)(
  '8,11,12: server requires distinct approvals in %s mode',
  async (mode) => {
    const { r, id, bill } = await setup(mode)
    const original = await state()
    expect(original.store.approvalMode).toBe(mode)
    await ok({ ...base(), ...r, kind: 'editPortion', portionId: id, seatNo: 1 })
    expect((await state()).tickets).toEqual([])
    expect((await state()).orders[0]?.portions[0]?.seatNo).toBe(1)
    const up = edit({ ...r, version: 4 }, id, ['egg', 'fried'])
    await fail({ ...up, reason: '  ' }, 'REASON_REQUIRED')
    if (mode === 'strict') await fail({ ...up, ...base() }, 'APPROVAL_REQUIRED')
    await ok({ ...up, ...base(), ...(mode === 'strict' ? manager : {}) })
    expect((await state()).orders[0]?.check).toMatchObject({ id: bill, due: 1445 })
    const down = edit({ ...r, version: 5 }, id, ['egg', 'white'])
    if (mode !== 'relaxed') await fail({ ...down, ...base() }, 'APPROVAL_REQUIRED')
    const cmd = { ...down, ...(mode !== 'relaxed' ? manager : {}) }
    const receipt = await ok(cmd)
    expect(await ok(cmd)).toEqual(receipt)
    await fail({ ...cmd, reason: 'different' }, 'COMMAND_MISMATCH')
    const s = await state()
    expect(s.orders[0]?.check).toMatchObject({ id: bill, due: 1295 })
    expect(s.tasks).toEqual(original.tasks)
    expect(s.stock).toEqual(original.stock)
    expect(s.tickets).toMatchObject([
      { kind: 'change', taskId: s.tasks[0]!.id, before: { total: 1295 }, after: { total: 1445 } },
      {
        kind: 'change',
        taskId: s.tasks[0]!.id,
        seatNo: 1,
        reason: down.reason,
        before: { total: 1445 },
        after: { total: 1295 },
      },
    ])
    const event = s.audit.find((a) => a.commandId === cmd.commandId && a.outcome === 'success')!
    expect(event).toMatchObject({ actor: 'Demo Lin', terminal: 'POS-01', at: expect.any(String) })
    expect(JSON.parse(event.detail)).toMatchObject({
      portionId: id,
      reason: cmd.reason,
      ...(mode !== 'relaxed' ? manager : {}),
    })
    const equal = edit({ ...r, version: 6 }, id, ['hot', 'white'])
    if (mode === 'strict') await fail({ ...equal, ...base() }, 'APPROVAL_REQUIRED')
    await ok({ ...equal, ...(mode === 'strict' ? manager : {}) })
    const remove = cancel({ ...r, version: 7 }, id)
    if (mode !== 'relaxed') await fail({ ...remove, ...base() }, 'APPROVAL_REQUIRED')
    await fail(
      { ...remove, ...base(), ...manager, restock: { unprepared: true, reason: '确认' } },
      'RESTOCK_APPROVAL_REQUIRED',
    )
    await ok({ ...remove, ...(mode === 'relaxed' ? {} : manager) })
    expect(await stock()).toBe(19)
    const end = { ...base(), ...r, version: 8, kind: 'cancelSent' as const, reason: '离店' }
    await fail({ ...end, ...base() }, 'APPROVAL_REQUIRED')
    await fail({ ...end, ...base(), ...manager, reason: '' }, 'REASON_REQUIRED')
    await ok({ ...end, ...manager })
    expect((await state()).orders[0]).toMatchObject({
      status: 'cancelled',
      payment: null,
      check: { id: bill, due: 0, status: 'cancelled' },
    })
    await ok(close(r.dayId))
    expect((await state()).days[0]?.report).toMatchObject({ orders: 0, due: 0, net: 0 })
  },
)
it('3,7: latest content on void, immutable original and locked paid order', async () => {
  await autoClear()
  const ref = await start()
  const a = (await ok({ ...add(ref), seatNo: 1 })).portionId!
  const b = (await ok({ ...add({ ...ref, version: 2 }, ['hot', 'fried']), seatNo: 2 })).portionId!
  const checkId = (await ok(send({ ...ref, version: 3 }, a, b))).checkId!
  const tea = (await ok({ ...add({ ...ref, version: 4 }, []), code: 'T01' })).portionId!
  await ok({ ...base(), ...ref, version: 5, kind: 'cancelPortion', portionId: tea })
  const initial = await state()
  await ok({ ...edit({ ...ref, version: 6 }, b, ['egg', 'fried']), seatNo: 2 })
  expect((await state()).orders[0]?.check?.due).toBe(2740)
  await ok(cancel({ ...ref, version: 7 }, b))
  const s = await state()
  expect(s.tasks).toEqual(initial.tasks)
  expect(s.stock).toEqual(initial.stock)
  expect(s.tickets).toMatchObject([
    { taskId: s.tasks[1]!.id, kind: 'change', before: { choices: [{ id: 'hot' }, { id: 'fried' }] } },
    {
      taskId: s.tasks[1]!.id,
      kind: 'void',
      before: { choices: [{ id: 'egg' }, { id: 'fried' }] },
      after: null,
      seatNo: 2,
    },
  ])
  expect(s.orders[0]?.check?.due).toBe(1295)
  const cash = { ...base(), ...ref, kind: 'cash' as const, checkId, version: 8, tendered: 1500 }
  await ok(cash)
  const paid = await state()
  const r = { ...ref, version: 9 }
  for (const c of [
    add(r),
    edit(r, a, ['hot', 'white']),
    { ...base(), ...r, kind: 'editPortion' as const, portionId: a, seatNo: 2 },
    cancel(r, a),
    { ...cash, ...base(), version: 9 },
  ])
    await fail(c, 'INVALID_STATE')
  expect((await state()).orders).toEqual(paid.orders)
  await ok(close(ref.dayId))
  expect((await state()).days[0]?.report).toMatchObject({ orders: 1, net: 1295, change: 205 })
})
it('7,14: rolls back after void ticket, then returns one unit only on approved retry', async () => {
  sql("UPDATE stock_pools SET remaining=1 WHERE id='general-tso'")
  const { r, id } = await setup()
  const cmd = { ...cancel(r, id), restock }
  const before = await state()
  expect(await stock()).toBe(0)
  await fail({ ...cmd, ...base(), restock: { ...restock, reason: ' ' } }, 'RESTOCK_REASON_REQUIRED')
  await fail({ ...cmd, ...base(), restock: { ...restock, unprepared: false } }, 'NOT_UNPREPARED')
  sql(`CREATE TRIGGER after_void BEFORE UPDATE ON commands
 WHEN EXISTS(SELECT 1 FROM kitchen_tickets WHERE command_id=NEW.id AND kind='void')
 BEGIN SELECT RAISE(ABORT,'ticket'); END`)
  await fail(cmd, 'INTERNAL')
  await restart()
  const after = await state()
  expect(after.orders).toEqual(before.orders)
  expect(after.tasks).toEqual(before.tasks)
  expect(after.tickets).toEqual([])
  expect(after.stock).toEqual(before.stock)
  expect(after.audit.filter((a) => a.commandId === cmd.commandId)).toMatchObject([
    { outcome: 'failure', detail: 'INTERNAL' },
  ])
  sql('DROP TRIGGER after_void')
  const receipt = await ok(cmd)
  await restart()
  expect(
    await ok({ ...cmd, restock: { reason: restock.reason, ...manager, unprepared: true } }),
  ).toEqual(receipt)
  await fail({ ...cmd, restock: { ...restock, reason: 'other' } }, 'COMMAND_MISMATCH')
  await fail({ ...cmd, ...base(), version: 4 }, 'INVALID_STATE')
  expect(await stock()).toBe(1)
  expect((await state()).tickets).toMatchObject([
    { kind: 'void', restock: { quantity: 1, ...manager, reason: restock.reason } },
  ])
  const db = new Database(file, { readonly: true })
  try {
    expect(
      db
        .prepare(
          `SELECT r.portion_id, r.command_id, r.quantity, d.pool_id, d.command_id AS original
    FROM stock_returns r JOIN stock_debits d ON r.portion_id=d.portion_id`,
        )
        .all(),
    ).toEqual([
      {
        portion_id: id,
        command_id: cmd.commandId,
        quantity: 1,
        pool_id: 'general-tso',
        original: before.tasks[0]!.commandId,
      },
    ])
    expect(db.prepare("SELECT count(*) FROM kitchen_tickets WHERE kind='void'").pluck().get()).toBe(1)
    expect(db.pragma('foreign_key_check')).toEqual([])
  } finally {
    db.close()
  }
})
it('9,15: no zero cash, no automatic restock, replacement on same check', async () => {
  const { r, id, bill } = await setup()
  await fail({ ...base(), ...r, kind: 'cancelSent', reason: '提前', ...manager }, 'INVALID_STATE')
  await ok(cancel(r, id))
  const empty = { ...r, version: 4 }
  await fail({ ...base(), ...empty, kind: 'cancelDraft' }, 'INVALID_STATE')
  await fail({ ...base(), ...empty, kind: 'cash', checkId: bill, tendered: 100 }, 'INVALID_STATE')
  await fail(seat(r.dayId), 'OCCUPIED')
  await fail(close(r.dayId), 'UNFINISHED')
  const tea = (await ok({ ...add(empty, []), code: 'T01' })).portionId!
  expect(tea).not.toBe(id)
  expect((await state()).orders[0]).toMatchObject({ total: 250, check: { id: bill, due: 0 } })
  await ok(send({ ...r, version: 5 }, tea))
  expect((await state()).orders[0]?.check).toMatchObject({ id: bill, due: 250 })
  expect(await stock()).toBe(19)
  const replaced = await state()
  expect(replaced.tasks).toMatchObject([
    { portionId: id, batchNo: 1 },
    { portionId: tea, batchNo: 2 },
  ])
  expect(replaced.tickets).toMatchObject([
    { taskId: replaced.tasks[0]!.id, kind: 'void', restock: null },
  ])
})
it('10: sent portion retains original pricing, concurrent edits cannot overwrite', async () => {
  const { r, id } = await setup()
  sql(
    "UPDATE menu SET offer=json_set(offer,'$.revision',2,'$.base',1395,'$.groups[1].options[1].extra',200) WHERE code='C12'",
  )
  const cmd = edit(r, id, ['egg', 'fried'])
  const results = await Promise.all([post(cmd), post({ ...cmd, ...base(), terminal: 'POS-02' })])
  expect(results.filter((x) => x.ok)).toHaveLength(1)
  expect(results.find((x) => !x.ok)?.error.code).toBe('VERSION_CONFLICT')
  const b = (await ok({ ...add({ ...r, version: 4 }, ['hot', 'fried']), revision: 2 })).portionId!
  await ok(send({ ...r, version: 5 }, b))
  await restart()
  expect((await state()).orders[0]).toMatchObject({
    total: 3040,
    check: { due: 3040 },
    portions: [
      { revision: 1, total: 1445 },
      { revision: 2, total: 1595 },
    ],
  })
  expect((await state()).tickets).toHaveLength(1)
})

it.each(['已制作', '状态未知'])('14: %s never returns the last portion by default', async (reason) => {
  sql("UPDATE stock_pools SET remaining=1 WHERE id='general-tso'")
  const { r, id } = await setup()
  await ok({ ...cancel(r, id), reason })
  const s = await state()
  expect(s.orders[0]?.check).toMatchObject({ due: 0, status: 'open' })
  expect(s.tickets).toMatchObject([{ kind: 'void', restock: null, reason }])
  expect(await stock()).toBe(0)
  await fail({ ...cancel({ ...r, version: 4 }, id), restock }, 'INVALID_STATE')
  expect(await stock()).toBe(0)
})
it('11: order requests cannot select approval policy or use a return approval for the cancellation', async () => {
  const { r, id } = await setup('strict')
  const before = await state()
  const attempt = { ...cancel(r, id), restock }
  const spoof = { ...attempt, approvalMode: 'relaxed' }
  await fail(spoof, 'INVALID')
  await fail(attempt, 'APPROVAL_REQUIRED')
  const denied = await state()
  expect(denied.audit[0]).toMatchObject({
    outcome: 'failure',
    detail: 'APPROVAL_REQUIRED',
    entityId: r.orderId,
  })
  expect(denied.orders).toEqual(before.orders)
  expect(denied.tasks).toEqual(before.tasks)
  expect(denied.stock).toEqual(before.stock)
  expect(denied.tickets).toEqual([])
  await ok({ ...attempt, ...base(), ...manager })
  expect(await stock()).toBe(20)
})

it.each(['relaxed', 'tiered', 'strict'] as const)(
  '11: unsent employee actions remain open in %s mode',
  async (mode) => {
    await restart(undefined, mode)
    const r = await start()
    const id = (await ok(add(r, ['hot', 'fried']))).portionId!
    await ok({
      ...base(),
      ...r,
      version: 2,
      kind: 'editPortion',
      portionId: id,
      choices: ['egg', 'white'],
      seatNo: 2,
    })
    expect((await state()).orders[0]).toMatchObject({
      total: 1295,
      portions: [{ seatNo: 2, status: 'unsent' }],
    })
    const remove = { ...base(), ...r, version: 3, kind: 'cancelPortion' as const, portionId: id }
    await fail({ ...remove, ...base(), restock }, 'INVALID_STATE')
    await ok(remove)
    const s = await state()
    expect(s.orders[0]).toMatchObject({ total: 0, check: null, portions: [{ status: 'cancelled' }] })
    expect(s.tasks).toEqual([])
    expect(s.tickets).toEqual([])
    expect(await stock()).toBe(20)
  },
)
