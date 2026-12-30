import { afterEach, beforeEach, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import type { Command, KitchenRequest, WorkBody } from '@dinehalo/contracts'
import type { PortionId } from '@dinehalo/domain-primitives'
import type { DB } from '../src/platform/schema.ts'
import { initialize } from '../src/platform/database.ts'
import { execute } from '../src/platform/commands.ts'
import { workBoard, changeWork } from '../src/modules/kitchen/board.ts'
import { kitchenAction, type Operator } from '../src/modules/kitchen/actions.ts'

const worker: Operator = { id: 'cook', role: 'kitchen', device: 'pass', stations: ['soup'] }
const cashier: Operator = { ...worker, id: 'till', role: 'cashier', stations: [] }
const manager: Operator = { ...cashier, id: 'boss', role: 'manager' }
const base = () => ({ terminal: 'POS-01', commandId: randomUUID() })
let db: DB
let dayId: string
async function ok(c: Command) {
  const r = await execute(db, c, randomUUID(), 'relaxed', async () => {})
  if (!r.ok) throw Error(r.error.code)
  return r.result
}
async function configure(station = 'soup', paper = false) {
  const config = {
    stations: [
      {
        id: station,
        mode: paper ? 'paper' : 'both',
        printers: ['fake'],
        warningMinutes: 2,
        overdueMinutes: 3,
      },
      { id: 'wok', mode: 'display', printers: [], warningMinutes: 10, overdueMinutes: 15 },
    ],
    printers: [
      { id: 'fake', kind: 'windows', address: 'TEST_ONLY', language: 'both', width: 80, large: false },
    ],
    rules: [
      { id: 'all', productId: 'pine-C12', station: 'wok' },
      { id: 'broth', productId: 'pine-C12', componentId: 'soup', station },
    ],
    autoReceipt: false,
  }
  const row = { id: 1, version: 1, body: JSON.stringify(config) }
  await db
    .insertInto('kitchen_config')
    .values(row)
    .onConflict((oc) => oc.column('id').doUpdateSet(row))
    .execute()
}
beforeEach(async () => {
  db = await initialize(':memory:')
  dayId = (await ok({ ...base(), kind: 'openDay' })).entityId
  await configure()
})
afterEach(async () => {
  await db.destroy()
})

async function meal() {
  const quick = await ok({
    ...base(),
    kind: 'quick',
    mode: 'toGo',
    dayId,
    revision: 1,
    code: 'C12',
    choices: ['egg', 'white'],
  })
  const ref = { orderId: quick.entityId, dayId, portionId: quick.portionId!, version: 2 }
  await ok({
    ...base(),
    kind: 'send',
    version: 1,
    dayId,
    orderId: quick.entityId,
    portionIds: [ref.portionId],
  })
  const soup = await db
    .selectFrom('kitchen_work')
    .selectAll()
    .where('component', '=', 'soup')
    .where('portion_id', '=', quick.portionId as PortionId)
    .executeTakeFirstOrThrow()
  const edit = async (approved = true) =>
    ok({
      ...base(),
      ...ref,
      kind: 'editPortion',
      reason: 'instead',
      seatNo: null,
      choices: ['hot', 'white'],
      ...(approved ? { approvedBy: 'Demo Chen' } : {}),
    })
  return { ...ref, soup, edit }
}
type Step = Extract<KitchenRequest, { action: 'work' }>['step']
const change = (id: string, version: number, step: Step, person = worker, reason?: string) =>
  db.transaction().execute((tx) =>
    changeWork(
      tx,
      {
        action: 'work',
        workId: id,
        version,
        step,
        commandId: randomUUID(),
        ...(reason ? { reason } : {}),
      },
      person,
      Date.now(),
    ),
  )
const board = (person = worker, now = Date.now(), acrossOrders = false, station?: string) =>
  db
    .transaction()
    .execute((tx) =>
      workBoard(tx, { action: 'board', acrossOrders, ...(station ? { station } : {}) }, person, now),
    )

it('K01 K02 K03 isolated and grouped by matching components, no printer configuration', async () => {
  const { soup } = await meal()
  await meal()
  expect((await board()).groups).toHaveLength(2)
  const full = await board(worker, soup.fired + 120000, true)
  expect(full.items).toHaveLength(2)
  expect(full.items[0]!.alert).toBe('warning')
  expect(full.groups[0]).toHaveLength(2)
  expect(JSON.stringify(full)).not.toContain('TEST_ONLY')
  expect(
    (await board(cashier, soup.fired + 180000, false, 'soup')).items.find((w) => w.id === soup.id)
      ?.alert,
  ).toBe('overdue')
  expect((await board(manager)).items).toHaveLength(6)
  await expect(board(worker, 0, false, 'wok')).rejects.toThrow('FORBIDDEN')
  await expect(change(soup.id, 1, 'start', { ...worker, stations: ['wok'] })).rejects.toThrow(
    'FORBIDDEN',
  )
  for (const role of ['cashier', 'expo', 'server'] as const)
    await expect(change(soup.id, 1, 'complete', { ...cashier, role })).rejects.toThrow('FORBIDDEN')
})

it('K04 K05 K08 notice blocks work, requires acknowledgement and explicit continuation or stop', async () => {
  const { soup, edit, orderId, portionId } = await meal()
  await change(soup.id, 1, 'start')
  expect((await db.selectFrom('kitchen_jobs').selectAll().execute())[0]?.status).toBe('stopped')
  await edit()
  await expect(change(soup.id, 3, 'complete')).rejects.toThrow('INVALID_STATE')
  await expect(change(soup.id, 3, 'continue')).rejects.toThrow('INVALID_STATE')
  await change(soup.id, 3, 'ack')
  expect((await board()).items[0]).toMatchObject({
    notice: 'change',
    ack: true,
    progress: 'started',
    body: { options: ['hot'] },
    previous: { options: ['egg'] },
  })
  await expect(change(soup.id, 4, 'complete')).rejects.toThrow('INVALID_STATE')
  await change(soup.id, 4, 'continue')
  await change(soup.id, 5, 'complete')
  await ok({
    ...base(),
    dayId,
    orderId,
    portionId,
    kind: 'cancelPortion',
    version: 3,
    reason: 'cancel',
    approvedBy: 'Demo Chen',
  })
  expect((await board(worker, Date.now() + 180000)).items[0]).toMatchObject({
    active: false,
    notice: 'void',
    ack: false,
  })
  await change(soup.id, 7, 'ack')
  await expect(change(soup.id, 8, 'continue')).rejects.toThrow('INVALID_STATE')
  await change(soup.id, 8, 'stop')
  expect((await board()).items).toEqual([])
})

it('K06 E02 completion and recall check version, revoke readiness, block after delivery', async () => {
  await configure('soup', true)
  const { soup } = await meal()
  await change(soup.id, 1, 'complete', cashier)
  await expect(change(soup.id, 1, 'recall', cashier)).rejects.toThrow('VERSION_CONFLICT')
  await db.updateTable('kitchen_work').set({ checked: 1 }).execute()
  await db.updateTable('pickups').set({ ready: new Date().toISOString() }).execute()
  await change(soup.id, 2, 'recall', cashier)
  expect((await board()).items[0]).toMatchObject({
    checked: false,
    fired: soup.fired,
    progress: 'unknown',
  })
  expect((await db.selectFrom('pickups').select('ready').executeTakeFirstOrThrow()).ready).toBeNull()
  expect((await board(manager)).items.filter((w) => w.checked)).toHaveLength(2)
  await change(soup.id, 3, 'complete', cashier)
  await db
    .updateTable('pickups')
    .set({
      ready: new Date().toISOString(),
      collected: new Date().toISOString(),
      actor: 'customer',
      terminal: 'pickup',
    })
    .execute()
  await expect(change(soup.id, 4, 'recall')).rejects.toThrow('INVALID_STATE')
})

it('K07 transfer requires stopping original station. One linked remake and no further debit', async () => {
  const { soup, edit } = await meal()
  await expect(change(soup.id, 1, 'remake', worker, 'spill')).rejects.toThrow('INVALID_STATE')
  await configure('other')
  await edit()
  const other = { ...worker, stations: ['other'] }
  const replacement = (await board(other)).items[0]!
  await change(replacement.id, 1, 'ack', other)
  await expect(change(replacement.id, 2, 'remake', other, 'lost broth')).rejects.toThrow('INVALID_STATE')
  await change(soup.id, 2, 'ack')
  await change(soup.id, 3, 'stop')
  await expect(change(replacement.id, 2, 'remake', other)).rejects.toThrow('REASON_REQUIRED')
  await change(replacement.id, 2, 'remake', other, 'lost broth')
  const next = (await board(other)).items
  expect(next).toHaveLength(1)
  expect(next[0]).toMatchObject({
    taskId: soup.task_id,
    progress: 'pending',
    notice: null,
    body: { loss: 'lost broth', remakeOf: replacement.id },
  })
  expect(next[0]!.id).not.toBe(replacement.id)
  expect(
    await db.selectFrom('kitchen_jobs').selectAll().where('work_id', '=', next[0]!.id).execute(),
  ).toHaveLength(1)
  expect(await db.selectFrom('stock_debits').selectAll().execute()).toHaveLength(1)
  expect(await db.selectFrom('checks').select('due').execute()).toEqual([{ due: 1295 }])
  const body: WorkBody = JSON.parse(
    (
      await db
        .selectFrom('kitchen_work')
        .select('body')
        .where('id', '=', next[0]!.id)
        .executeTakeFirstOrThrow()
    ).body,
  )
  expect(body.printers[0]?.id).toBe('fake')
})
it('K06 a repeated completion replays after recall and a stale second screen cannot mutate it', async () => {
  const { soup } = await meal()
  const input = {
    action: 'work' as const,
    commandId: randomUUID(),
    step: 'complete' as const,
    workId: soup.id,
    version: 1,
  }
  const complete = () => db.transaction().execute((tx) => kitchenAction(tx, input, worker))
  const result = await complete()
  await expect(change(soup.id, 1, 'complete', manager)).rejects.toThrow('VERSION_CONFLICT')
  await change(soup.id, 2, 'recall')
  expect(await complete()).toEqual(result)
  expect((await board()).items[0]).toMatchObject({
    progress: 'started',
    version: 3,
    fired: soup.fired,
    alert: 'none',
  })
  expect(
    await db
      .selectFrom('kitchen_events')
      .select('seq')
      .where('command_id', '=', input.commandId)
      .execute(),
  ).toHaveLength(1)
  await expect(
    db.transaction().execute((tx) => kitchenAction(tx, { ...input, step: 'recall' }, worker)),
  ).rejects.toThrow('COMMAND_MISMATCH')
})

it('K07 a pending unapproved edit never permits an independent remake', async () => {
  const { soup, edit } = await meal()
  await edit(false)
  await change(soup.id, 2, 'ack')
  await expect(change(soup.id, 3, 'remake', worker, 'discarded')).rejects.toThrow('APPROVAL_REQUIRED')
  expect((await board()).items[0]).toMatchObject({
    progress: 'pending',
    version: 3,
    notice: 'change',
    ack: true,
  })
})

it('B06 K06 table moves change only current location, sealed dine-in orders cannot be recalled', async () => {
  const orderId = (await ok({ ...base(), kind: 'seat', dayId, tableId: 'A03', guests: 1 })).entityId
  const ref = { dayId, orderId }
  const portion = (
    await ok({
      ...base(),
      ...ref,
      kind: 'add',
      version: 1,
      code: 'C12',
      revision: 1,
      choices: ['egg', 'white'],
    })
  ).portionId!
  const sent = await ok({ ...base(), ...ref, kind: 'send', version: 2, portionIds: [portion] })
  const current = await db
    .selectFrom('dining_sessions')
    .select(['session_id as sessionId', 'version'])
    .executeTakeFirstOrThrow()
  await ok({ ...base(), ...current, kind: 'moveTable', dayId, tableId: 'A05', orderVersion: 3 })
  const soup = (await board()).items[0]!
  expect(soup).toMatchObject({ currentTable: 'A05', body: { tableId: 'A03' } })
  await change(soup.id, 1, 'complete')
  await ok({ ...base(), ...ref, kind: 'cash', version: 4, checkId: sent.checkId!, tendered: 1300 })
  await db.updateTable('days').set({ closed: new Date().toISOString(), report: '{}' }).execute()
  await expect(change(soup.id, 2, 'recall')).rejects.toThrow('INVALID_STATE')
  expect((await board()).items).toEqual([])
})
