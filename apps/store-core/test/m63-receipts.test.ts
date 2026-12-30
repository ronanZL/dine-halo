import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, it, expect } from 'vitest'
import type { Command, KitchenConfig } from '@dinehalo/contracts'
import { initialize } from '../src/platform/database.ts'
import { execute } from '../src/platform/commands.ts'
import { snapshot } from '../src/queries.ts'
import type { DB } from '../src/platform/schema.ts'
import { readConfig, publishConfig } from '../src/modules/kitchen/config.ts'
import { kitchenAction } from '../src/modules/kitchen/actions.ts'
let db: DB
beforeEach(async () => {
  db = await initialize(':memory:')
})
afterEach(async () => db.destroy())
const base = () => ({ terminal: 'POS-01', commandId: randomUUID() })
async function ok(c: Command) {
  const r = await execute(db, c, randomUUID(), 'relaxed', async () => {})
  if (!r.ok) throw Error(r.error.code)
  return r.result
}
const manager = { role: 'manager' as const, id: 'demo', device: 'main', stations: [] }
const jobs = () => db.selectFrom('kitchen_jobs').selectAll().execute()
it.each([true, false])('P08 P11 original per bill and replay, split=%s', async (split) => {
  await db.transaction().execute(async (tx) => {
    const { config } = await readConfig(tx)
    const printer: KitchenConfig['printers'][number] = {
      id: 'POS',
      kind: 'windows',
      address: 'Fake',
      width: 80,
      language: split ? 'en' : 'zh',
      large: false,
    }
    await publishConfig(
      tx,
      { ...config, printers: [printer], receiptPrinter: 'POS', autoReceipt: split },
      0,
    )
  })
  const dayId = (await ok({ ...base(), kind: 'openDay' })).entityId
  const orderId = (await ok({ ...base(), kind: 'seat', dayId, tableId: 'A03', guests: 2 })).entityId
  const ref = { dayId, orderId }
  const portionIds = [
    (
      await ok({
        ...base(),
        ...ref,
        kind: 'add',
        version: 1,
        code: 'C12',
        revision: 1,
        choices: ['egg', 'white'],
      })
    ).portionId!,
  ]
  const sent = await ok({ ...base(), ...ref, version: 2, kind: 'send', portionIds })
  let pay: Command = {
    ...base(),
    ...ref,
    version: 3,
    kind: 'cash',
    checkId: sent.checkId!,
    tendered: 1500,
  }
  if (split) {
    await ok({
      ...base(),
      kind: 'saveSplit',
      dayId,
      targets: [{ orderId, version: 3 }],
      confirm: true,
      bills: [{ portionIds: [] }, { portionIds: [] }],
      rules: [{ method: 'equal', portionIds, targets: [{ bill: 0 }, { bill: 1 }] }],
    })
    const plan = (await db.transaction().execute((tx) => snapshot(tx, 'relaxed'))).splits![0]!
    pay = {
      ...base(),
      kind: 'payBills',
      dayId,
      planId: plan.id,
      quote: plan.quote!,
      billIds: plan.bills.map((b) => b.id),
      tendered: 1500,
    }
  }
  const paid = await ok(pay)
  expect(await ok(pay)).toEqual(paid)
  const list = await jobs()
  expect(list).toHaveLength(split ? 2 : 1)
  expect(list[0]!.body).toContain(paid.paymentId!)
  expect(list[0]!.body).toContain('$2.05')
  const lines = (JSON.parse(list[0]!.body) as { lines: string[] }).lines
  expect(lines.at(-1)).toBe(split ? 'Change $2.05' : '找零 $2.05')
  expect(lines.some((line) => line.startsWith(split ? 'Payment ' : '流水 '))).toBe(true)
  expect(list[0]!.status).toBe(split ? 'pending' : 'manual')
  if (split) await db.updateTable('kitchen_jobs').set({ status: 'submitted' }).execute()
  const command = {
    action: 'print' as const,
    step: split ? ('copy' as const) : ('issue' as const),
    jobId: list[0]!.id,
    version: 1,
    reason: 'verified',
    commandId: randomUUID(),
  }
  const run = () => db.transaction().execute((tx) => kitchenAction(tx, command, manager))
  expect(await run()).toEqual(await run())
  expect(await jobs()).toHaveLength(list.length + 1)
  const extra = (await jobs()).find((j) => j.original)
  expect(extra?.original).toBe(command.jobId)
  if (split) expect(extra?.body).toContain('COPY ONLY')
  expect(await db.selectFrom('kitchen_work').selectAll().execute()).toHaveLength(3)
})
