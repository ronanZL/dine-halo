import { randomUUID } from 'node:crypto'
import { sql } from 'kysely'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { Command } from '@dinehalo/contracts'
import { execute } from '../src/platform/commands.ts'
import { initialize } from '../src/platform/database.ts'
import type { DB } from '../src/platform/schema.ts'

let db: DB
beforeEach(async () => {
  db = await initialize(':memory:')
})
afterEach(async () => {
  await db.destroy()
})

const base = () => ({ terminal: 'POS-01', commandId: randomUUID() })
const submit = (c: Command) => execute(db, c, randomUUID(), 'relaxed', async () => {})
async function ok(c: Command) {
  const r = await submit(c)
  if (!r.ok) throw Error(r.error.code)
  return r.result
}
async function setup() {
  const dayId = (await ok({ ...base(), kind: 'openDay' })).entityId
  const orderId = (await ok({ ...base(), kind: 'seat', dayId, tableId: 'A03', guests: 2 })).entityId
  const ref = { dayId, orderId }
  const add = async (version: number, choices: string[]) =>
    (await ok({ ...base(), ...ref, kind: 'add', code: 'C12', revision: 1, version, choices })).portionId!
  const first = await add(1, ['egg', 'white'])
  const second = await add(2, ['hot', 'fried'])
  return { ref, first, second }
}
const work = () => db.selectFrom('kitchen_work').selectAll().orderBy('id').execute()
const stock = async () =>
  (
    await db
      .selectFrom('stock_pools')
      .select('remaining')
      .where('id', '=', 'general-tso')
      .executeTakeFirstOrThrow()
  ).remaining

it('B04 B05 send rolls back both portions, then replays only the original receipt', async () => {
  const { ref, first, second } = await setup()
  const send = { ...base(), ...ref, kind: 'send' as const, version: 3, portionIds: [first, second] }
  await sql
    .raw(
      "CREATE TRIGGER fail_last BEFORE INSERT ON kitchen_work WHEN (SELECT COUNT(*) FROM kitchen_work)=5 BEGIN SELECT RAISE(ABORT,'last component'); END",
    )
    .execute(db)
  expect(await submit(send)).toMatchObject({ ok: false, error: { code: 'INTERNAL' } })
  expect(await stock()).toBe(20)
  expect(await work()).toHaveLength(0)
  for (const name of ['checks', 'tasks', 'kitchen_batches'] as const)
    expect(await db.selectFrom(name).selectAll().execute()).toHaveLength(0)
  expect(await db.selectFrom('portions').select('status').execute()).toEqual([
    { status: 'unsent' },
    { status: 'unsent' },
  ])
  expect(
    await db.selectFrom('audit').select('outcome').where('command_id', '=', send.commandId).execute(),
  ).toEqual([{ outcome: 'failure' }])
  expect(
    await db
      .selectFrom('commands')
      .select('result')
      .where('id', '=', send.commandId)
      .executeTakeFirstOrThrow(),
  ).toEqual({ result: null })
  await sql.raw('DROP TRIGGER fail_last').execute(db)
  const receipt = await ok(send)
  await ok({ ...base(), ...ref, kind: 'add', code: 'T01', revision: 1, version: 4, choices: [] })
  expect(await ok(send)).toEqual(receipt)
  expect(await submit({ ...send, portionIds: [first] })).toMatchObject({
    ok: false,
    error: { code: 'COMMAND_MISMATCH' },
  })
  expect(await stock()).toBe(18)
  expect(await work()).toHaveLength(6)
  expect(await db.selectFrom('checks').select('due').execute()).toEqual([{ due: 2740 }])
})
const setupConfig = async (
  version: number,
  station = 'wok',
  mode: 'paper' | 'both' = 'both',
  device = 'P1',
) => {
  const config = {
    stations: [
      { id: station, mode, printers: [device, device], warningMinutes: 10, overdueMinutes: 15 },
    ],
    printers: [
      { id: device, kind: 'windows', address: 'mock', width: 80, language: 'both', large: false },
    ],
    rules: [{ id: 'default', station, productId: 'pine-C12' }],
    autoReceipt: false,
  }
  const row = { id: 1, version, body: JSON.stringify(config) }
  await db
    .insertInto('kitchen_config')
    .values(row)
    .onConflict((oc) => oc.column('id').doUpdateSet(row))
    .execute()
}
const jobs = () => db.selectFrom('kitchen_jobs').selectAll().orderBy('id').execute()
it('B02 route failure before commit does not consume portions or generate receivables', async () => {
  const { ref, first, second } = await setup()
  await db
    .insertInto('kitchen_config')
    .values({
      id: 1,
      version: 1,
      body: JSON.stringify({ stations: [], rules: [], printers: [], autoReceipt: false }),
    })
    .execute()
  expect(
    await submit({ ...base(), ...ref, kind: 'send', version: 3, portionIds: [first, second] }),
  ).toMatchObject({ ok: false, error: { code: 'KITCHEN_ROUTE' } })
  expect(await stock()).toBe(20)
  expect(await work()).toHaveLength(0)
  expect(await db.selectFrom('checks').select('due').execute()).toHaveLength(0)
})

it('B03 P01 one work per component, frozen station and targets at actual fire', async () => {
  const { ref, first, second } = await setup()
  await setupConfig(1)
  await ok({ ...base(), ...ref, kind: 'holdPortion', version: 3, portionId: second })
  await ok({ ...base(), ...ref, kind: 'send', version: 4, portionIds: [first] })
  const prior = await work()
  expect(prior).toHaveLength(3)
  expect(await jobs()).toHaveLength(3)
  expect(prior.map((w) => w.component).sort()).toEqual(['main', 'rice', 'soup'])
  for (const w of prior) {
    expect(w).toMatchObject({ station: 'wok', progress: 'pending', portion_id: first })
    expect(JSON.parse(w.body)).toMatchObject({
      tableId: 'A03',
      mode: 'both',
      batchNo: 1,
      configVersion: 1,
      printers: [{ id: 'P1' }],
    })
  }
  await setupConfig(2, 'paper', 'paper', 'P2')
  await ok({ ...base(), ...ref, kind: 'firePortion', version: 5, portionId: second })
  const all = await work()
  expect(all.filter((w) => w.portion_id === first)).toEqual(prior)
  expect(all).toHaveLength(6)
  for (const w of all.filter((w) => w.portion_id === second)) {
    expect(w).toMatchObject({ station: 'paper', progress: 'unknown' })
    expect(JSON.parse(w.body)).toMatchObject({
      mode: 'paper',
      batchNo: 2,
      configVersion: 2,
      printers: [{ id: 'P2' }],
    })
  }
  expect(await jobs()).toHaveLength(6)
  expect(await db.selectFrom('checks').select('due').execute()).toEqual([{ due: 2740 }])
})

it('K04 K05 K07 isolate a changed soup, require approval, stop old printer and notify both stations', async () => {
  const { ref, first, second } = await setup()
  await setupConfig(1)
  await ok({ ...base(), ...ref, kind: 'send', version: 3, portionIds: [first, second] })
  const prior = await work()
  const soup = prior.find((w) => w.portion_id === first && w.component === 'soup')!
  await db
    .updateTable('kitchen_work')
    .set({ progress: 'started', checked: 1 })
    .where('id', '=', soup.id)
    .execute()
  await setupConfig(2, 'other', 'paper', 'P2')
  const edit = {
    ...base(),
    ...ref,
    kind: 'editPortion' as const,
    version: 4,
    portionId: first,
    choices: ['hot', 'white'],
    seatNo: null,
    reason: 'changed soup',
  }
  expect(await submit(edit)).toMatchObject({ ok: false, error: { code: 'APPROVAL_REQUIRED' } })
  expect(await jobs()).toHaveLength(6)
  await ok({ ...edit, commandId: randomUUID(), approvedBy: 'Demo Chen' })
  const changed = await work()
  expect(changed.filter((w) => w.id !== soup.id && w.station === 'wok')).toEqual(
    prior.filter((w) => w.id !== soup.id),
  )
  expect(changed.find((w) => w.id === soup.id)).toMatchObject({
    active: 0,
    notice: 'void',
    checked: 0,
    ack: 0,
    version: 2,
  })
  expect(changed.find((w) => w.station === 'other')).toMatchObject({
    active: 1,
    notice: 'change',
    component: 'soup',
    previous: soup.body,
    progress: 'unknown',
    ack: 0,
  })
  expect((await jobs()).filter((j) => j.status === 'stopped')).toHaveLength(1)
  expect((await jobs()).filter((j) => j.kind === 'change')).toHaveLength(2)
})

it('B06 K04 a table move and reopening do not reprint. Only the changed soup keeps its original printer', async () => {
  const { ref, first, second } = await setup()
  await setupConfig(1)
  await ok({ ...base(), ...ref, kind: 'send', version: 3, portionIds: [first, second] })
  const before = await work()
  const originalJobs = await jobs()
  const current = await db
    .selectFrom('dining_sessions')
    .select(['session_id as sessionId', 'version'])
    .executeTakeFirstOrThrow()
  await ok({
    ...base(),
    ...current,
    kind: 'moveTable',
    dayId: ref.dayId,
    tableId: 'A06',
    orderVersion: 4,
  })
  await ok({ ...base(), kind: 'seat', dayId: ref.dayId, tableId: 'A03', guests: 1 })
  expect(await work()).toEqual(before)
  expect(await jobs()).toEqual(originalJobs)
  await setupConfig(2, 'wok', 'both', 'P2')
  await ok({
    ...base(),
    ...ref,
    kind: 'editPortion',
    version: 5,
    portionId: first,
    choices: ['hot', 'white'],
    seatNo: null,
    reason: 'replace soup',
  })
  const changed = await work()
  const soup = changed.find((w) => w.portion_id === first && w.component === 'soup')!
  expect(changed.filter((w) => w.id !== soup.id)).toEqual(before.filter((w) => w.id !== soup.id))
  expect(soup).toMatchObject({
    notice: 'change',
    ack: 0,
    version: 2,
    active: 1,
    previous: before.find((w) => w.id === soup.id)!.body,
  })
  expect(JSON.parse(soup.body)).toMatchObject({ options: ['hot'], tableId: 'A06', configVersion: 1 })
  expect(JSON.parse(soup.previous!)).toMatchObject({ options: ['egg'], tableId: 'A03' })
  expect((await jobs()).filter((j) => j.kind === 'change')).toMatchObject([
    { printer: 'P1', work_id: soup.id },
  ])
})
