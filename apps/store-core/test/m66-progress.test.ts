import { afterEach, beforeEach, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import type { Command } from '@dinehalo/contracts'
import type { OrderId } from '@dinehalo/domain-primitives'
import type { DB } from '../src/platform/schema.ts'
import { initialize } from '../src/platform/database.ts'
import { execute } from '../src/platform/commands.ts'
import { changeWork } from '../src/modules/kitchen/board.ts'
import { packItem } from '../src/modules/kitchen/packing.ts'
import { progressBoard } from '../src/modules/kitchen/progress.ts'
import type { Operator } from '../src/modules/kitchen/actions.ts'

const manager: Operator = { id: 'boss', role: 'manager', device: 'pass', stations: [] }
const expo: Operator = { ...manager, id: 'pack', role: 'expo' }
const base = () => ({ terminal: 'POS-01', commandId: randomUUID() })
let db: DB
let dayId: string
async function ok(c: Command) {
  const r = await execute(db, c, randomUUID(), 'relaxed', async () => {})
  if (!r.ok) throw Error(r.error.code)
  return r.result
}
const board = () => db.transaction().execute(progressBoard)
const version = async (orderId: string) =>
  (
    await db
      .selectFrom('orders')
      .select('version')
      .where('id', '=', orderId as OrderId)
      .executeTakeFirstOrThrow()
  ).version
beforeEach(async () => {
  db = await initialize(':memory:')
  dayId = (await ok({ ...base(), kind: 'openDay' })).entityId
})
afterEach(async () => {
  await db.destroy()
})

it('groups kitchen progress by order and keeps delivered tickets on the board', async () => {
  const quick = await ok({
    ...base(),
    kind: 'quick',
    mode: 'toGo',
    dayId,
    revision: 1,
    code: 'C12',
    choices: ['egg', 'white'],
  })
  const sent = await ok({
    ...base(),
    kind: 'send',
    dayId,
    orderId: quick.entityId,
    version: 1,
    portionIds: [quick.portionId!],
  })
  const first = (await board())[0]!
  expect(first.orderId).toBe(quick.entityId)
  expect(first.collected).toBe(false)
  expect(first.items.length).toBeGreaterThan(0)
  expect(first.items.every((item) => item.progress === 'pending' && item.portionNo === 1)).toBe(true)
  expect(first.when).toBe(first.queued)
  for (const item of first.items)
    await db
      .transaction()
      .execute((tx) =>
        changeWork(
          tx,
          { action: 'work', commandId: randomUUID(), workId: item.id, version: 1, step: 'complete' },
          manager,
          Date.now(),
        ),
      )
  const cooked = (await board())[0]!
  expect(cooked.items.every((item) => item.progress === 'completed')).toBe(true)
  for (const item of cooked.items)
    await db.transaction().execute((tx) =>
      packItem(
        tx,
        {
          action: 'pack',
          commandId: randomUUID(),
          workId: item.id,
          version: 2,
          checked: true,
        },
        expo,
        Date.now(),
      ),
    )
  await ok({
    ...base(),
    kind: 'cash',
    dayId,
    orderId: quick.entityId,
    version: await version(quick.entityId),
    checkId: sent.checkId!,
    tendered: 1500,
  })
  await ok({
    ...base(),
    kind: 'pickup',
    dayId,
    orderId: quick.entityId,
    version: await version(quick.entityId),
    step: 'ready',
  })
  await ok({
    ...base(),
    kind: 'pickup',
    dayId,
    orderId: quick.entityId,
    version: await version(quick.entityId),
    step: 'collect',
  })
  const handed = (await board()).find((order) => order.orderId === quick.entityId)!
  expect(handed.collected).toBe(true)
  expect(handed.paid).toBe(true)
  expect(handed.ready).toBe(true)
})

it('falls back to queued tasks when kitchen work is absent', async () => {
  const demo = async (c: Command) => {
    const r = await execute(db, c, randomUUID(), 'relaxed')
    if (!r.ok) throw Error(r.error.code)
    return r.result
  }
  const seat = await demo({ ...base(), kind: 'seat', guests: 2, dayId, tableId: 'A03' })
  const added = await demo({
    ...base(),
    kind: 'add',
    dayId,
    orderId: seat.entityId,
    version: 1,
    code: 'C12',
    revision: 1,
    choices: ['egg', 'white'],
  })
  await demo({
    ...base(),
    kind: 'send',
    dayId,
    orderId: seat.entityId,
    version: 2,
    portionIds: [added.portionId!],
  })
  expect(await db.selectFrom('kitchen_work').selectAll().execute()).toHaveLength(0)
  const order = (await board()).find((row) => row.orderId === seat.entityId)!
  expect(order.tableId).toBe('A03')
  expect(order.items).toMatchObject([{ progress: 'pending', portionNo: 1, batchNo: 1 }])
})
