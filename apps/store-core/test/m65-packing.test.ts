import { afterEach, beforeEach, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import type { Command, WorkView } from '@dinehalo/contracts'
import type { DB } from '../src/platform/schema.ts'
import { initialize } from '../src/platform/database.ts'
import { execute } from '../src/platform/commands.ts'
import { changeWork } from '../src/modules/kitchen/board.ts'
import { packBoard, packItem, packOrder } from '../src/modules/kitchen/packing.ts'
import { publishConfig, readConfig } from '../src/modules/kitchen/config.ts'
import type { Operator } from '../src/modules/kitchen/actions.ts'

const expo: Operator = { id: 'pack', role: 'expo', device: 'pass', stations: [] }
const manager: Operator = { ...expo, id: 'boss', role: 'manager' }
const cashier: Operator = { ...expo, id: 'till', role: 'cashier' }
const base = () => ({ terminal: 'POS-01', commandId: randomUUID() })
let db: DB
let dayId: string
const submit = (c: Command) => execute(db, c, randomUUID(), 'relaxed', async () => {})
async function ok(c: Command) {
  const r = await submit(c)
  if (!r.ok) throw Error(r.error.code)
  return r.result
}
beforeEach(async () => {
  db = await initialize(':memory:')
  dayId = (await ok({ ...base(), kind: 'openDay' })).entityId
})
afterEach(async () => {
  await db.destroy()
})
async function meal(mode: 'toGo' | 'eatIn' = 'toGo') {
  const quick = await ok({
    ...base(),
    kind: 'quick',
    mode,
    dayId,
    revision: 1,
    code: 'C12',
    choices: ['egg', 'white'],
  })
  const ref = { dayId, orderId: quick.entityId }
  const sent = await ok({ ...base(), ...ref, kind: 'send', version: 1, portionIds: [quick.portionId!] })
  const pay = (version: number) =>
    ok({ ...base(), ...ref, kind: 'cash', version, checkId: sent.checkId!, tendered: 1500 })
  const pickup = (version: number, step: 'ready' | 'collect'): Command => ({
    ...base(),
    ...ref,
    kind: 'pickup',
    version,
    step,
  })
  return { ref, pay, pickup }
}
const board = (person = expo) => db.transaction().execute((tx) => packBoard(tx, person))
const order = async () => (await board()).orders[0]!
const work = (w: WorkView, step: 'complete' | 'recall') =>
  db
    .transaction()
    .execute((tx) =>
      changeWork(
        tx,
        { action: 'work', commandId: randomUUID(), workId: w.id, version: w.version, step },
        manager,
        Date.now(),
      ),
    )
const check = (w: WorkView, checked = true, person = expo) =>
  db
    .transaction()
    .execute((tx) =>
      packItem(
        tx,
        { action: 'pack', commandId: randomUUID(), workId: w.id, version: w.version, checked },
        person,
        Date.now(),
      ),
    )
async function finish() {
  for (const w of (await order()).items) await work(w, 'complete')
  for (const w of (await order()).items) await check(w)
}
async function cook() {
  for (const w of (await order()).items) await work(w, 'complete')
}
const packAll = (person = expo) =>
  db.transaction().execute(async (tx) => {
    const current = (await packBoard(tx, person)).orders[0]!
    await packOrder(
      tx,
      {
        action: 'packOrder',
        commandId: randomUUID(),
        orderId: current.orderId,
        version: current.version,
      },
      person,
      Date.now(),
    )
  })
async function setPackCheck(required: boolean) {
  const { config, version } = await db.transaction().execute(readConfig)
  await db
    .transaction()
    .execute((tx) => publishConfig(tx, { ...config, requirePackCheck: required }, version))
}

it('E01 E02 enforces completion, scope and version, revokes readiness on uncheck or recall', async () => {
  const { pickup } = await meal()
  const first = (await order()).items[0]!
  await expect(check(first)).rejects.toThrow()
  await expect(board({ ...expo, role: 'kitchen' })).rejects.toThrow()
  await expect(board({ ...expo, role: 'server' })).rejects.toThrow()
  await work(first, 'complete')
  const completed = (await board(cashier)).orders[0]!.items.find((w) => w.id === first.id)!
  await expect(check(completed, true, cashier)).rejects.toThrow()
  await check(completed)
  await expect(check(completed, false)).rejects.toThrow()
  expect(await submit(pickup(2, 'ready'))).toMatchObject({
    ok: false,
    error: { code: 'PICKUP_BLOCKED' },
  })
  for (const w of (await order()).items.filter((w) => !w.checked)) await work(w, 'complete')
  for (const w of (await order()).items.filter((w) => !w.checked)) await check(w)
  await ok(pickup(2, 'ready'))
  await check((await order()).items[0]!, false)
  expect(await order()).toMatchObject({ ready: false, eligible: false })
  await check((await order()).items[0]!)
  await ok(pickup(3, 'ready'))
  await work((await order()).items[0]!, 'recall')
  expect(await order()).toMatchObject({ ready: false, eligible: false })
  expect((await order()).items.filter((w) => w.checked)).toHaveLength(2)
})

it('E03 rolls back unpaid handoff and commits exactly once after payment', async () => {
  const { pay, pickup } = await meal()
  await finish()
  await ok(pickup(2, 'ready'))
  expect(await submit(pickup(3, 'collect'))).toMatchObject({ ok: false })
  expect(await db.selectFrom('kitchen_handoffs').selectAll().execute()).toHaveLength(0)
  await pay(3)
  expect(await order()).toMatchObject({ ready: true, eligible: true, paid: true })
  const item = (await order()).items[0]!
  const collect = pickup(4, 'collect')
  expect(await ok(collect)).toEqual(await ok(collect))
  expect(await submit(pickup(4, 'collect'))).toMatchObject({ ok: false })
  expect(await db.selectFrom('kitchen_handoffs').selectAll().execute()).toHaveLength(1)
  expect((await board()).orders).toHaveLength(0)
  await expect(check(item, false)).rejects.toThrow()
  await expect(work(item, 'recall')).rejects.toThrow()
})

it('E05 next-day packing and collection preserve the original report and leave new sales at zero', async () => {
  const { pay, pickup, ref } = await meal()
  const paid = await pay(2)
  await ok({ ...base(), dayId, kind: 'confirmCash', paymentId: paid.paymentId! })
  await ok({ ...base(), dayId, kind: 'closeDay', carry: [ref.orderId] })
  const reports = async () =>
    (await db.selectFrom('days').select('report').where('closed', 'is not', null).execute()).map(
      (d) => d.report!,
    )
  const [sealed] = await reports()
  expect(JSON.parse(sealed!).net).toBe(1295)
  const next = (await ok({ ...base(), kind: 'openDay' })).entityId
  await finish()
  await ok(pickup(3, 'ready'))
  await ok(pickup(4, 'collect'))
  await ok({ ...base(), dayId: next, kind: 'closeDay' })
  const result = await reports()
  expect(result).toContain(sealed)
  expect(result.map((r) => JSON.parse(r).net).sort()).toEqual([0, 1295])
})

it('E07 paid counter order remains visible without allowing unchecked pickup', async () => {
  const { pay, pickup } = await meal()
  await pay(2)
  expect(await order()).toMatchObject({ mode: 'toGo', paid: true, eligible: false })
  expect(await submit(pickup(3, 'ready'))).toMatchObject({ ok: false })
  await finish()
  await ok(pickup(3, 'ready'))
  await ok(pickup(4, 'collect'))
})

it('E07 partial service does not gate eat-in settlement', async () => {
  const { pay } = await meal('eatIn')
  await work((await order()).items[0]!, 'complete')
  await check((await order()).items[0]!)
  expect(await order()).toMatchObject({ mode: 'eatIn', paid: false, eligible: false })
  await pay(2)
  expect(await order()).toMatchObject({ paid: true })
})

it('E01 missing soup and unsent extra portions cannot be hidden by checking the rest', async () => {
  const { ref, pickup } = await meal()
  await finish()
  await db.deleteFrom('kitchen_work').where('component', '=', 'soup').execute()
  expect(await order()).toMatchObject({ missing: 1, eligible: false })
  expect(await submit(pickup(2, 'ready'))).toMatchObject({
    ok: false,
    error: { code: 'PICKUP_BLOCKED' },
  })
  const added = await ok({
    ...base(),
    ...ref,
    kind: 'add',
    version: 2,
    code: 'T01',
    revision: 1,
    choices: [],
  })
  await ok({ ...base(), ...ref, kind: 'holdPortion', version: 3, portionId: added.portionId! })
  expect(await order()).toMatchObject({ missing: 2, eligible: false })
  expect(await submit(pickup(4, 'ready'))).toMatchObject({ ok: false, error: { code: 'UNSENT' } })
})
it('E01 missing pre-upgrade tasks require explicit review', async () => {
  const { pickup } = await meal()
  const task = await db.selectFrom('tasks').select('id').executeTakeFirstOrThrow()
  await db.deleteFrom('kitchen_work').execute()
  await db
    .insertInto('kitchen_legacy')
    .values({ task_id: task.id, reviewed_at: null, reviewer: null, reason: null })
    .execute()
  expect(await submit(pickup(2, 'ready'))).toMatchObject({
    ok: false,
    error: { code: 'PICKUP_BLOCKED' },
  })
  await db
    .insertInto('employees')
    .values({ id: 'boss', name: 'Test Boss', active: 1, temporary: 0, pin: null, role: 'manager' })
    .execute()
  await db
    .updateTable('kitchen_legacy')
    .set({ reviewed_at: Date.now(), reviewer: 'boss', reason: 'verified' })
    .execute()
  expect(await order()).toMatchObject({ missing: 0, eligible: true })
  await ok(pickup(2, 'ready'))
})
it('E02 changing the soup keeps the other checks and blocks readiness pending resolution', async () => {
  const { ref, pickup } = await meal()
  await finish()
  await ok(pickup(2, 'ready'))
  const portionId = (await order()).items[0]!.portionId
  await ok({
    ...base(),
    ...ref,
    kind: 'editPortion',
    version: 3,
    portionId,
    seatNo: null,
    choices: ['hot', 'white'],
    reason: 'replace',
    approvedBy: 'Demo Chen',
  })
  const changed = await order()
  expect(changed).toMatchObject({ ready: false, eligible: false })
  expect(changed.items.filter((w) => w.checked)).toHaveLength(2)
  expect(changed.items.find((w) => w.component === 'soup')).toMatchObject({
    checked: false,
    notice: 'change',
  })
  expect(await submit(pickup(4, 'ready'))).toMatchObject({
    ok: false,
    error: { code: 'PICKUP_BLOCKED' },
  })
})
it('E04 a partial table can settle and clear without linking checks to later guests', async () => {
  const seat = () => ok({ ...base(), dayId, kind: 'seat', tableId: 'A03', guests: 2 })
  const ref = { dayId, orderId: (await seat()).entityId }
  const added = await ok({
    ...base(),
    ...ref,
    kind: 'add',
    version: 1,
    code: 'C12',
    revision: 1,
    choices: ['egg', 'white'],
  })
  const sent = await ok({ ...base(), ...ref, kind: 'send', version: 2, portionIds: [added.portionId!] })
  await work((await order()).items[0]!, 'complete')
  await check((await order()).items[0]!)
  expect(await order()).toMatchObject({ tableId: 'A03', mode: 'table', paid: false, eligible: false })
  await ok({ ...base(), ...ref, kind: 'cash', version: 3, checkId: sent.checkId!, tendered: 1300 })
  const targets = await db
    .selectFrom('dining_sessions')
    .select(['session_id as sessionId', 'version'])
    .execute()
  expect(await submit({ ...base(), dayId, kind: 'clearTables', targets })).toMatchObject({
    ok: false,
    error: { code: 'UNFINISHED' },
  })
  const payment = await db.selectFrom('payments').select('id').executeTakeFirstOrThrow()
  await ok({ ...base(), dayId, kind: 'confirmCash', paymentId: payment.id })
  await ok({ ...base(), dayId, kind: 'clearTables', targets })
  const next = await seat()
  expect(next.entityId).not.toBe(ref.orderId)
  expect((await board()).orders.filter((o) => o.tableId === 'A03')).toHaveLength(0)
})

it('checks a finished takeout order in one action and keeps recall scoped to one item', async () => {
  const { pickup } = await meal()
  await expect(packAll()).rejects.toThrow()
  await cook()
  await expect(packAll(cashier)).rejects.toThrow()
  await packAll()
  expect((await order()).items.every((w) => w.checked)).toBe(true)
  expect(await order()).toMatchObject({ eligible: true })
  await ok(pickup(2, 'ready'))
  await work((await order()).items[0]!, 'recall')
  expect(await order()).toMatchObject({ ready: false, eligible: false })
  expect((await order()).items.filter((w) => w.checked)).toHaveLength(2)
})

it('lets ready skip packing checks when the store turns the requirement off', async () => {
  const { pay, pickup } = await meal()
  await setPackCheck(false)
  expect(await submit(pickup(2, 'ready'))).toMatchObject({
    ok: false,
    error: { code: 'PICKUP_BLOCKED' },
  })
  await cook()
  expect(await order()).toMatchObject({ eligible: true })
  expect((await order()).items.every((w) => !w.checked)).toBe(true)
  await ok(pickup(2, 'ready'))
  await pay(3)
  await setPackCheck(true)
  expect(await order()).toMatchObject({ ready: true, eligible: false })
  await ok(pickup(4, 'collect'))
})
