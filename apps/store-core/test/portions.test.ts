import { expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { createServer } from '../src/server.ts'
import {
  autoClear,
  file,
  base,
  post,
  state,
  ok,
  fail,
  seat,
  start,
  add,
  send,
  close,
  sql,
  restart,
  type Ref,
} from './harness.ts'
import { makeM1, oldSend, oldReceipt, oldReport } from './m1-fixture.ts'
import type { State } from '@dinehalo/contracts'

const edit = (ref: Ref, portionId: string, seatNo: number | null, choices?: string[]) => ({
  ...base(),
  ...ref,
  kind: 'editPortion' as const,
  portionId,
  seatNo,
  ...(choices ? { choices } : {}),
})
const cancel = (ref: Ref, portionId: string) => ({
  ...base(),
  ...ref,
  kind: 'cancelPortion' as const,
  portionId,
})

it('1, 8: keeps independent seats, original IDs, deltas and history before sending', async () => {
  const ref = await start()
  const first = (await ok({ ...add(ref), seatNo: 1 })).portionId!
  const second = (await ok({ ...add({ ...ref, version: 2 }, ['hot', 'fried']), seatNo: 2 })).portionId!
  expect((await state()).orders[0]?.total).toBe(2740)
  const cmd = edit({ ...ref, version: 3 }, second, 2, ['hot', 'white'])
  const receipt = await ok(cmd)
  expect((await state()).orders[0]?.total).toBe(2590)
  await ok(edit({ ...ref, version: 4 }, second, null, ['hot', 'fried']))
  await ok(edit({ ...ref, version: 5 }, second, 2))
  await restart()
  expect(await ok(cmd)).toEqual(receipt)
  await fail({ ...cmd, seatNo: 1 }, 'COMMAND_MISMATCH')
  await fail({ ...cmd, choices: ['hot', 'fried'] }, 'COMMAND_MISMATCH')
  const s = await state()
  expect(s.orders[0]).toMatchObject({
    version: 6,
    total: 2740,
    check: null,
    portions: [
      { id: first, seatNo: 1, status: 'unsent', total: 1295, choices: [{ id: 'egg' }, { id: 'white' }] },
      {
        id: second,
        seatNo: 2,
        status: 'unsent',
        total: 1445,
        choices: [{ id: 'hot' }, { id: 'fried' }],
      },
    ],
  })
  expect(s.tasks).toEqual([])
  const success = s.audit.filter((a) => a.commandId === cmd.commandId && a.outcome === 'success')
  expect(success).toHaveLength(1)
  expect(JSON.parse(success[0]!.detail)).toMatchObject({
    portionId: second,
    before: { total: 1445 },
    after: { total: 1295 },
  })
})

it('4: only one terminal can edit the same version, even after a receipt failure', async () => {
  const ref = await start()
  const id = (await ok(add(ref))).portionId!
  const a = edit({ ...ref, version: 2 }, id, 1, ['hot', 'fried'])
  const b = { ...edit({ ...ref, version: 2 }, id, 2, ['wonton', 'white']), terminal: 'POS-02' }
  const before = await state()
  sql("CREATE TRIGGER fault BEFORE UPDATE ON commands BEGIN SELECT RAISE(ABORT,'fault'); END")
  await fail(a, 'INTERNAL')
  expect((await state()).orders).toEqual(before.orders)
  sql('DROP TRIGGER fault')
  const results = await Promise.all([post(a), post(b)])
  expect(results.filter((r) => r.ok)).toHaveLength(1)
  expect(results.find((r) => !r.ok)?.error.code).toBe('VERSION_CONFLICT')
  const s = await state()
  expect(s.orders[0]).toMatchObject({
    version: 3,
    portions: [results[0]?.ok ? { seatNo: 1, total: 1445 } : { seatNo: 2, total: 1295 }],
  })
  expect(s.audit.filter((a) => a.kind === 'editPortion' && a.outcome === 'failure')).toHaveLength(2)
})

it('validates seats, ownership, choices, stale versions and cancellation state', async () => {
  const ref = await start()
  await fail({ ...add(ref), seatNo: 5 }, 'INVALID_SEAT')
  const id = (await ok(add(ref))).portionId!
  const other = (await ok({ ...seat(ref.dayId), tableId: 'A01' })).entityId
  await fail(cancel({ ...ref, orderId: other }, id), 'NOT_FOUND')
  await fail(edit({ ...ref, orderId: other }, id, null), 'NOT_FOUND')
  const current = { ...ref, version: 2 }
  await fail(edit(current, id, 0), 'INVALID')
  await fail(edit(current, id, 5), 'INVALID_SEAT')
  await fail(edit(current, id, null, ['hot']), 'INVALID_CHOICES')
  await fail(edit(current, id, 1, ['hot', 'hot']), 'INVALID_CHOICES')
  await fail({ ...base(), ...current, kind: 'cancelDraft' }, 'INVALID_STATE')
  const cmd = cancel(current, id)
  const receipt = await ok(cmd)
  const empty = { ...ref, version: 3 }
  await fail(edit(empty, id, null), 'INVALID_STATE')
  await fail(cancel(empty, id), 'INVALID_STATE')
  await fail(send(empty), 'EMPTY')
  await fail({ ...base(), ...empty, kind: 'cancelEmpty' }, 'INVALID_STATE')
  await fail(seat(ref.dayId), 'OCCUPIED')
  await ok({ ...base(), ...empty, kind: 'cancelDraft' })
  await ok(seat(ref.dayId))
  expect(await ok(cmd)).toEqual(receipt)
})

it('excludes cancelled portions from tasks, billing, cash and day close, allows sent reseating and locks paid portions', async () => {
  await autoClear()
  const ref = await start()
  const id = (await ok(add(ref))).portionId!
  await ok(cancel({ ...ref, version: 2 }, id))
  const active = (await ok({ ...add({ ...ref, version: 3 }), code: 'T01', choices: [] })).portionId!
  const sent = await ok(send({ ...ref, version: 4 }, active))
  const s = await state()
  expect(s.orders[0]).toMatchObject({
    total: 250,
    check: { due: 250 },
    portions: [
      { id, status: 'cancelled' },
      { id: active, status: 'sent' },
    ],
  })
  expect(s.tasks).toMatchObject([{ portionId: active }])
  await ok(edit({ ...ref, version: 5 }, active, 2))
  await fail(cancel({ ...ref, version: 6 }, active), 'REASON_REQUIRED')
  await ok({ ...base(), ...ref, version: 6, kind: 'cash', checkId: sent.checkId!, tendered: 300 })
  await fail(cancel({ ...ref, version: 7 }, active), 'INVALID_STATE')
  await ok(close(ref.dayId))
  expect((await state()).days[0]?.report).toMatchObject({ due: 250, net: 250, orders: 1 })
})

it('10: reprices against all original options after a menu change and restart', async () => {
  const ref = await start()
  const id = (await ok(add(ref))).portionId!
  sql(
    "UPDATE menu SET offer=json_set(offer,'$.revision',2,'$.base',1395,'$.groups[1].options[1].extra',200) WHERE code='C12'",
  )
  await restart()
  await ok(edit({ ...ref, version: 2 }, id, null, ['egg', 'fried']))
  await ok({ ...add({ ...ref, version: 3 }, ['egg', 'fried']), revision: 2 })
  const order = (await state()).orders[0]!
  expect(order).toMatchObject({
    total: 3040,
    portions: [
      { revision: 1, total: 1445 },
      { revision: 2, total: 1595 },
    ],
  })
  expect(order.portions[0]?.offer?.groups[1]?.options[1]?.extra).toBe(150)
  await ok(send({ ...ref, version: 4 }, ...order.portions.map((p) => p.id)))
  await restart()
  expect((await state()).orders[0]).toMatchObject({ total: 3040, check: { due: 3040 } })
})

it.each(['same', 'new', 'inconsistent'] as const)(
  '16: upgrades M1 with changed menu = %s, handles rollback and replay',
  async (menu) => {
    const changed = menu !== 'same'
    const path = file + '.m1'
    await makeM1(path, menu)
    const db = new Database(path)
    db.exec(
      "CREATE TRIGGER fault BEFORE INSERT ON kysely_migration BEGIN SELECT RAISE(ABORT,'fault'); END",
    )
    db.close()
    await expect(createServer({ dbPath: path })).rejects.toThrow()
    const probe = new Database(path)
    try {
      expect(
        probe.prepare("SELECT name FROM pragma_table_info('portions') WHERE name='status'").all(),
      ).toEqual([])
      probe.exec('DROP TRIGGER fault')
    } finally {
      probe.close()
    }
    for (let n = 0; n < 2; n++) {
      const server = await createServer({ dbPath: path })
      try {
        const s = (await server.inject('/api/state')).json<State>()
        expect(s.tasks).toMatchObject([
          { id: 'task1', portionId: 'p1', commandId: 'send1', batchNo: 1, snapshot: { total: 1295 } },
        ])
        expect(s.stock.find((p) => p.code === 'C12')?.remaining).toBe(20)
        expect(s.days.find((d) => d.id === 'd1')?.report).toEqual(oldReport)
        expect(s.orders.find((o) => o.id === 'o1')).toMatchObject({
          total: 1295,
          payment: { id: 'pay1', paid: 1295 },
          portions: [{ id: 'p1', status: 'sent' }],
        })
        expect(s.orders.find((o) => o.id === 'o2')).toMatchObject({
          total: 1295,
          portions: [{ id: 'p2', status: 'unsent', seatNo: null }],
        })
        const submit = async (payload: object) =>
          (await server.inject({ url: '/api/commands', method: 'POST', payload })).json()
        expect(await submit(oldSend)).toEqual({ ok: true, result: oldReceipt })
        if (n === 1) {
          const cmd = edit({ dayId: 'd2', orderId: 'o2', version: 2 }, 'p2', 1, ['egg', 'fried'])
          expect(await submit(cmd)).toMatchObject(
            changed ? { ok: false, error: { code: 'ORIGINAL_MENU_MISSING' } } : { ok: true },
          )
          if (changed)
            expect(
              await submit(edit({ dayId: 'd2', orderId: 'o2', version: 2 }, 'p2', 1)),
            ).toMatchObject({ ok: true })
          const live = (await server.inject('/api/state'))
            .json<State>()
            .orders.find((o) => o.id === 'o2')
          expect(live).toMatchObject({ total: changed ? 1295 : 1445, portions: [{ seatNo: 1 }] })
        }
      } finally {
        await server.close()
      }
    }
  },
)

it('rolls back an uncommitted cancellation and accepts simultaneous identical retries once', async () => {
  const ref = await start()
  const portionId = (await ok(add(ref))).portionId!
  const cmd = cancel({ ...ref, version: 2 }, portionId)
  const before = await state()
  sql(`CREATE TRIGGER before_receipt BEFORE UPDATE ON commands WHEN NEW.result IS NOT NULL
     BEGIN SELECT RAISE(ABORT,'receipt unavailable'); END`)
  await fail(cmd, 'INTERNAL')
  await restart()
  expect((await state()).orders).toEqual(before.orders)
  sql('DROP TRIGGER before_receipt')
  const [first, second] = await Promise.all([ok(cmd), ok(cmd)])
  expect(first).toEqual(second)
  await restart()
  expect(await ok(cmd)).toEqual(first)
  const after = await state()
  expect(after.orders[0]).toMatchObject({
    version: 3,
    total: 0,
    portions: [{ id: portionId, status: 'cancelled' }],
  })
  expect(after.audit.filter((a) => a.commandId === cmd.commandId)).toMatchObject([
    { outcome: 'success' },
    { outcome: 'failure' },
  ])
  expect(after.tasks).toEqual([])
})
