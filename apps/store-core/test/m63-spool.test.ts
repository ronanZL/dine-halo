import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { Command, KitchenConfig } from '@dinehalo/contracts'
import { execute } from '../src/platform/commands.ts'
import { initialize } from '../src/platform/database.ts'
import type { DB } from '../src/platform/schema.ts'
import { enqueueJob, type TicketBody } from '../src/modules/kitchen/jobs.ts'
import { claimJob, finishJob, recoverSending } from '../src/modules/kitchen/spool.ts'
import { ticketLines } from '../src/modules/kitchen/ticket.ts'

let db: DB
beforeEach(async () => {
  db = await initialize(':memory:')
})
afterEach(async () => {
  await db.destroy()
})
const printer: KitchenConfig['printers'][number] = {
  kind: 'windows',
  address: 'fixture',
  width: 58,
  language: 'both',
  large: false,
  id: 'printer',
}
const test: TicketBody = { title: '测试 / TEST', lines: ['Fixture'], target: printer }
const claim = (now: number) => db.transaction().execute((tx) => claimJob(tx, now))
const finish = (id: string, outcome: 'unsent' | 'submitted' | 'unknown', now: number) =>
  db.transaction().execute((tx) => finishJob(tx, id, outcome, 'evidence', now))
const get = (id: string) =>
  db.selectFrom('kitchen_jobs').selectAll().where('id', '=', id).executeTakeFirstOrThrow()
const attempts = (id: string) =>
  db.selectFrom('kitchen_attempts').select('event').where('job_id', '=', id).orderBy('seq').execute()
const enqueue = (at: number) => db.transaction().execute((tx) => enqueueJob(tx, 'test', test, at))

async function setup() {
  const config: KitchenConfig = {
    stations: [
      { id: 'tea', mode: 'both', printers: [printer.id], warningMinutes: 5, overdueMinutes: 10 },
    ],
    rules: [{ id: 'tea', station: 'tea', productId: 'pine-T01' }],
    printers: [printer],
    autoReceipt: false,
  }
  await db
    .insertInto('kitchen_config')
    .values({ id: 1, body: JSON.stringify(config), version: 1 })
    .execute()
  const base = () => ({ terminal: 'POS-01', commandId: randomUUID() })
  async function ok(c: Command) {
    const r = await execute(db, c, randomUUID(), 'relaxed', async () => {})
    if (!r.ok) throw Error(r.error.code)
    return r.result
  }
  const dayId = (await ok({ ...base(), kind: 'openDay' })).entityId
  const orderId = (await ok({ ...base(), kind: 'seat', dayId, tableId: 'A03', guests: 2 })).entityId
  const { portionId } = await ok({
    ...base(),
    kind: 'add',
    dayId,
    orderId,
    version: 1,
    code: 'T01',
    choices: [],
    revision: 1,
  })
  await ok({ ...base(), kind: 'send', dayId, orderId, version: 2, portionIds: [portionId!] })
  const row = await db.selectFrom('kitchen_jobs').selectAll().executeTakeFirstOrThrow()
  const body = JSON.parse(row.body) as TicketBody
  return { row, body, now: row.created, workId: row.work_id! }
}

it('P02 P04 recovers only in-flight work, rejects late callbacks and never re-sends unknowns', async () => {
  const id = await enqueue(100)
  await db.transaction().execute(recoverSending)
  expect((await Promise.all([claim(101), claim(101)])).filter(Boolean)).toHaveLength(1)
  await db.transaction().execute(recoverSending)
  await finish(id, 'submitted', 200)
  expect(await claim(300_000)).toBeNull()
  expect((await get(id)).status).toBe('unknown')
  expect(await attempts(id)).toEqual([{ event: 'sending' }, { event: 'unknown' }])
})
it('P03 retries only at the three slots and expires without catching up', async () => {
  const id = await enqueue(0)
  for (const at of [0, 5000, 15000, 30000]) {
    expect((await claim(at))?.id).toBe(id)
    await finish(id, 'unsent', at)
    expect(await claim(at + 1)).toBeNull()
  }
  expect(await get(id)).toMatchObject({ slot: 3, status: 'unsent', first_failure: 0 })
  expect(await claim(120000)).toBeNull()
  expect((await get(id)).status).toBe('expired')
  const late = await enqueue(0)
  expect((await claim(115000))?.id).toBe(late)
  await finish(late, 'unsent', 115000)
  expect(await claim(120000)).toBeNull()
  expect((await get(late)).status).toBe('expired')
})
it('P05 P07 earlier unknown blocks the same portion and printer but not a second target', async () => {
  const { row, body, now, workId } = await setup()
  await claim(now)
  await finish(row.id, 'unknown', now)
  await db.updateTable('kitchen_work').set({ notice: 'void', active: 0 }).execute()
  const cancel = { ...body, title: '撤销 / VOID' }
  const next = await db.transaction().execute((tx) => enqueueJob(tx, 'change', cancel, now, workId))
  const other = await db
    .transaction()
    .execute((tx) =>
      enqueueJob(
        tx,
        'change',
        { ...cancel, target: { ...printer, id: 'B', address: 'other' } },
        now,
        workId,
      ),
    )
  expect((await claim(now))?.id).toBe(other)
  expect((await get(next)).detail).toBe('blocked')
  await finish(other, 'submitted', now)
  await db.updateTable('kitchen_jobs').set({ status: 'resolved' }).where('id', '=', row.id).execute()
  expect((await claim(now + 20))?.id).toBe(next)
  await finish(next, 'submitted', now + 20)
  expect(await claim(now + 30)).toBeNull()
})
it.each(['started', 'retired', 'delivered'] as const)(
  'P06 stops an old production job when %s, allows a marked copy',
  async (state) => {
    const { row, body, now, workId } = await setup()
    await claim(now)
    await finish(row.id, 'unsent', now)
    if (state === 'delivered') {
      const work = await db.selectFrom('kitchen_work').selectAll().executeTakeFirstOrThrow()
      await db
        .insertInto('kitchen_handoffs')
        .values({ order_id: work.order_id, actor: 'employee', device: 'desk', at: now })
        .execute()
    } else
      await db
        .updateTable('kitchen_work')
        .set(state === 'retired' ? { active: 0 } : { progress: 'started' })
        .execute()
    expect(await claim(now + 5000)).toBeNull()
    expect((await get(row.id)).status).toBe('stopped')
    const copy = await db
      .transaction()
      .execute((tx) =>
        enqueueJob(tx, 'production', { ...body, title: '补打 COPY ONLY' }, now + 5000, workId, row.id),
      )
    expect((await claim(now + 5001))?.id).toBe(copy)
  },
)
it('P09 prints a fixed snapshot, before and after, original note, location, title and language', async () => {
  const { body } = await setup()
  const note = '请单独打包'.repeat(10)
  const work = { ...body.work!, note, zh: '蛋花汤', en: 'Egg Drop' }
  const ticket = { ...body, work, previous: body.work!, title: '改菜 / CHANGE' }
  const lines = ticketLines(ticket)
  const text = lines.join('')
  expect(text).toContain('A03')
  expect(text).toContain(note)
  expect(text).toContain('茉莉花茶')
  expect(text).toContain('蛋花汤')
  expect(text).toContain('Egg Drop')
  expect(lines.every((l) => Array.from(l).length <= 32)).toBe(true)
  const en = ticketLines({ ...ticket, target: { ...printer, language: 'en', large: true } })
  expect(en.join('')).not.toContain('蛋花汤')
  expect(en.join('')).toContain(note)
  expect(en.length).toBeGreaterThan(lines.length)
  expect(ticketLines(ticket)).toEqual(lines)
})

it('P07 an expired change cannot be rerouted after another edit to the same component', async () => {
  const { body, workId, now } = await setup()
  const { enqueueWork } = await import('../src/modules/kitchen/jobs.ts')
  const { printAction } = await import('../src/modules/kitchen/print-admin.ts')
  const { readConfig } = await import('../src/modules/kitchen/config.ts')
  const change = async (note: string, at: number) =>
    db.transaction().execute(async (tx) => {
      const row = await tx
        .updateTable('kitchen_work')
        .set((eb) => ({
          version: eb('version', '+', 1),
          notice: 'change' as const,
          previous: eb.ref('body'),
          body: JSON.stringify({ ...body.work, note }),
        }))
        .where('id', '=', workId)
        .returningAll()
        .executeTakeFirstOrThrow()
      await enqueueWork(tx, row, 'change', at)
    })
  await db.transaction().execute(async (tx) => {
    const { config } = await readConfig(tx)
    config.printers.push({ ...printer, id: 'backup', address: 'backup' })
    await tx
      .updateTable('kitchen_config')
      .set({ body: JSON.stringify(config) })
      .execute()
  })
  await change('no ice', now + 1)
  expect(await claim(now + 120002)).toBeNull()
  const expired = await db
    .selectFrom('kitchen_jobs')
    .selectAll()
    .where('kind', '=', 'change')
    .executeTakeFirstOrThrow()
  expect(expired.status).toBe('expired')
  await change('extra ice', now + 120003)
  await expect(
    db.transaction().execute((tx) =>
      printAction(
        tx,
        {
          action: 'print',
          jobId: expired.id,
          version: expired.version,
          commandId: randomUUID(),
          step: 'reroute',
          printer: 'backup',
          reason: 'checked',
        },
        now + 120004,
        'manager',
      ),
    ),
  ).rejects.toThrow()
  expect((await get(expired.id)).status).toBe('expired')
  expect((await claim(now + 120005))?.body).toContain('extra ice')
  expect(
    await db.selectFrom('kitchen_jobs').select('id').where('printer', '=', 'backup').execute(),
  ).toHaveLength(0)
})

it('P05 P07 only the failed printer can be rerouted and verification is mandatory', async () => {
  const { row, body, now, workId } = await setup()
  const { printAction } = await import('../src/modules/kitchen/print-admin.ts')
  const { readConfig } = await import('../src/modules/kitchen/config.ts')
  const second = { ...printer, id: 'second', address: 'Fake2' }
  const backup = { ...printer, id: 'backup', address: 'Fake3' }
  const failed = await db.transaction().execute(async (tx) => {
    const { config } = await readConfig(tx)
    config.printers.push(second, backup)
    await tx
      .updateTable('kitchen_config')
      .set({ body: JSON.stringify(config) })
      .execute()
    return enqueueJob(tx, 'production', { ...body, target: second }, now, workId)
  })
  expect((await claim(now))?.id).toBe(row.id)
  await finish(row.id, 'submitted', now)
  expect((await claim(now))?.id).toBe(failed)
  await finish(failed, 'unknown', now)
  const act = async (step: 'reroute' | 'verify') => {
    const job = await get(failed)
    return db.transaction().execute((tx) =>
      printAction(
        tx,
        {
          action: 'print',
          jobId: failed,
          commandId: randomUUID(),
          step,
          version: job.version,
          printer: 'backup',
          reason: 'verified at pass',
        },
        now,
        'manager',
      ),
    )
  }
  await expect(act('reroute')).rejects.toThrow()
  await act('verify')
  const copy = await act('reroute')
  expect(await get(row.id)).toMatchObject({ status: 'submitted' })
  expect(await get(failed)).toMatchObject({ status: 'resolved' })
  expect(await claim(now + 1)).toMatchObject({ id: copy, original: failed, printer: 'backup' })
  await finish(copy, 'submitted', now + 2)
  expect(await claim(now + 6000)).toBeNull()
  expect(await db.selectFrom('kitchen_work').selectAll().execute()).toHaveLength(1)
})
