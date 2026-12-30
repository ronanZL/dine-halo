import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { sql } from 'kysely'
import { demoManager, type Command } from '@dinehalo/contracts'
import type { BusinessDayId } from '@dinehalo/domain-primitives'
import { initialize } from '../src/platform/database.ts'
import type { DB, Schema } from '../src/platform/schema.ts'
import { execute } from '../src/platform/commands.ts'
import { carryPreview, confirmCarry } from '../src/modules/kitchen/carry.ts'
import { enqueueJob } from '../src/modules/kitchen/jobs.ts'
import { claimJob, finishJob } from '../src/modules/kitchen/spool.ts'
import { printAction } from '../src/modules/kitchen/print-admin.ts'

let db: DB
let dayId: BusinessDayId
const base = () => ({ terminal: 'POS-01', actor: demoManager, commandId: randomUUID() })
const send = (input: Command) => execute(db, input, randomUUID(), 'relaxed', async () => {})
async function ok(input: Command) {
  const result = await send(input)
  if (!result.ok) throw Error(result.error.code)
  return result.result
}
const close = (kitchenReview?: string) => ({
  ...base(),
  kind: 'closeDay' as const,
  dayId,
  ...(kitchenReview ? { kitchenReview } : {}),
})
const preview = () => db.transaction().execute((tx) => carryPreview(tx, dayId))
beforeEach(async () => {
  db = await initialize(':memory:')
  dayId = (await ok({ ...base(), kind: 'openDay' })).entityId as BusinessDayId
})
afterEach(async () => {
  await db.destroy()
})

async function job(status: Schema['kitchen_jobs']['status']) {
  const id = await db.transaction().execute((tx) =>
    enqueueJob(
      tx,
      'receipt',
      {
        title: 'test',
        target: {
          id: 'P1',
          kind: 'windows',
          address: 'mock',
          width: 58,
          language: 'en',
          large: false,
        },
        lines: [],
      },
      Date.now(),
    ),
  )
  await db.updateTable('kitchen_jobs').set({ status }).where('id', '=', id).execute()
  return id
}
const find = async (id: string) =>
  db.selectFrom('kitchen_jobs').selectAll().where('id', '=', id).executeTakeFirstOrThrow()

it('E08 pending snapshots invalidate on status change, even if the last alert disappeared', async () => {
  for (const status of ['submitted', 'resolved', 'manual'] as const) await job(status)
  expect(await preview()).toBeUndefined()
  const stopped = await job('stopped')
  const before = await preview()
  expect(before?.printing).toHaveLength(1)
  await db.transaction().execute((tx) =>
    printAction(
      tx,
      {
        action: 'print',
        step: 'resolve',
        jobId: stopped,
        commandId: randomUUID(),
        version: 1,
        reason: 'checked',
      },
      Date.now(),
      'manager',
    ),
  )
  expect(await preview()).toBeUndefined()
  await expect(
    db.transaction().execute((tx) => confirmCarry(tx, close(before!.token), Date.now())),
  ).rejects.toMatchObject({ code: 'KITCHEN_PENDING' })
})
it('E08 all outstanding jobs included, sending becomes unknown, prior and late callbacks cannot deliver old tickets', async () => {
  const ids = []
  for (const status of ['pending', 'unsent', 'sending', 'expired', 'unknown'] as const)
    ids.push(await job(status))
  const before = await preview()
  expect(before?.printing).toHaveLength(5)
  expect(await send(close())).toMatchObject({ ok: false, error: { code: 'KITCHEN_PENDING' } })
  const [pending, unsent, sending] = ids
  await db.updateTable('kitchen_jobs').set({ version: 2 }).where('id', '=', pending!).execute()
  expect(await send(close(before!.token))).toMatchObject({
    ok: false,
    error: { code: 'KITCHEN_PENDING' },
  })
  const current = (await preview())!
  expect(current.token).not.toBe(before!.token)
  const command = close(current.token)
  await sql
    .raw(
      "CREATE TRIGGER fail_carry BEFORE INSERT ON kitchen_carry BEGIN SELECT RAISE(ABORT,'failed'); END",
    )
    .execute(db)
  expect(await send(command)).toMatchObject({ ok: false, error: { code: 'INTERNAL' } })
  expect((await find(pending!)).status).toBe('pending')
  expect((await db.selectFrom('days').selectAll().executeTakeFirstOrThrow()).closed).toBeNull()
  await sql.raw('DROP TRIGGER fail_carry').execute(db)
  const receipt = await ok(command)
  expect(await ok(command)).toEqual(receipt)
  expect((await find(pending!)).status).toBe('expired')
  expect((await find(unsent!)).status).toBe('expired')
  await db.transaction().execute((tx) => finishJob(tx, sending!, 'submitted', 'late', Date.now()))
  expect((await find(sending!)).status).toBe('unknown')
  const saved = await db.selectFrom('kitchen_carry').selectAll().execute()
  expect(saved).toHaveLength(1)
  expect(saved[0]?.actor).toBe(demoManager)
  expect(JSON.parse(saved[0]!.body)).toEqual(current)
  dayId = (await ok({ ...base(), kind: 'openDay' })).entityId as BusinessDayId
  expect((await preview())?.printing).toHaveLength(5)
  expect(await db.transaction().execute((tx) => claimJob(tx, Date.now()))).toBeNull()
})

it('E05 E08 payment and pickup checks remain mandatory. Carry never acknowledges a change or a legacy review', async () => {
  const order = await ok({
    ...base(),
    kind: 'quick',
    mode: 'toGo',
    dayId,
    code: 'D12',
    revision: 1,
    choices: [],
  })
  const ref = { dayId, orderId: order.entityId }
  const sent = await ok({ ...base(), ...ref, kind: 'send', version: 1, portionIds: [order.portionId!] })
  const work = await db.selectFrom('kitchen_work').selectAll().executeTakeFirstOrThrow()
  await db
    .insertInto('kitchen_legacy')
    .values({ task_id: work.task_id, reviewer: null, reviewed_at: null, reason: null })
    .execute()
  await db.updateTable('kitchen_work').set({ notice: 'change', ack: 0 }).execute()
  const before = (await preview())!
  expect(before.legacy).toHaveLength(1)
  expect(before.notices).toHaveLength(1)
  expect(await send(close(before.token))).toMatchObject({ ok: false, error: { code: 'UNFINISHED' } })
  const paid = await ok({
    ...base(),
    ...ref,
    kind: 'cash',
    version: 2,
    checkId: sent.checkId!,
    tendered: 2000,
  })
  await ok({ ...base(), dayId, kind: 'confirmCash', paymentId: paid.paymentId! })
  await db.updateTable('kitchen_work').set({ ack: 1, version: 2 }).execute()
  const current = (await preview())!
  expect(current.token).not.toBe(before.token)
  expect(current.notices).toHaveLength(1)
  expect(await send(close(current.token))).toMatchObject({ ok: false, error: { code: 'PICKUP_REVIEW' } })
  await ok({ ...close(current.token), carry: [order.entityId] })
  expect((await db.selectFrom('kitchen_work').selectAll().executeTakeFirstOrThrow()).notice).toBe(
    'change',
  )
  expect(
    (await db.selectFrom('kitchen_legacy').selectAll().executeTakeFirstOrThrow()).reviewed_at,
  ).toBeNull()
  const sealed = await db
    .selectFrom('days')
    .select('report')
    .where('id', '=', dayId)
    .executeTakeFirstOrThrow()
  expect(JSON.parse(sealed.report!).net).toBe(1495)
})
