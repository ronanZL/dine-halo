import { later } from './later.ts'
import { expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { resolve } from 'node:path'
import Database from 'better-sqlite3'
import { initialize } from '../src/platform/database.ts'
import { execute } from '../src/platform/commands.ts'
import { snapshot } from '../src/queries.ts'
import type { Command } from '@dinehalo/contracts'
import { fixture, ok } from './upgrade-fixture.ts'
const base = () => ({ commandId: randomUUID(), terminal: 'POS-01' })
mkdirSync('.local/test', { recursive: true })
const path = () => resolve(mkdtempSync(resolve('.local/test/m7-')), 'store.sqlite')
it('C05 registration rolls back both tables and preserves cash history', async () => {
  const { path: file } = await fixture(true)
  await (await initialize(file, true)).destroy()
  const sql = new Database(file)
  try {
    const sealed = sql.prepare('SELECT report FROM days WHERE closed IS NOT NULL').all()
    sql.exec(
      later +
        "DROP TABLE m7_ops; DROP TABLE m7_config; DELETE FROM kysely_migration WHERE name='021_payments'; CREATE TRIGGER stop BEFORE INSERT ON kysely_migration WHEN NEW.name='021_payments' BEGIN SELECT RAISE(ABORT,'registration'); END",
    )
    await expect(initialize(file, true)).rejects.toThrow('registration')
    expect(sql.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'm7_%'").all()).toEqual([])
    sql.exec('DROP TRIGGER stop')
    await (await initialize(file, true)).destroy()
    expect(sql.prepare("select json_extract(body,'$.amount') from m7_ops").pluck().all()).toEqual([2740])
    expect(sql.prepare('SELECT report FROM days WHERE closed IS NOT NULL').all()).toEqual(sealed)
    expect(sql.pragma('foreign_key_check')).toEqual([])
  } finally {
    sql.close()
  }
})
it('A01 F05 F08 T03 C03 cash split replay, lockout, tip, closing and refund', async () => {
  const db = await initialize(path())
  try {
    const run = (c: Command) => ok(db, c)
    const state = () => db.transaction().execute((tx) => snapshot(tx, 'relaxed', true))
    await run({ ...base(), kind: 'clearMode', mode: 'auto', version: (await state()).dining!.version })
    const dayId = (await run({ ...base(), kind: 'openDay' })).entityId
    const orderId = (await run({ ...base(), kind: 'seat', dayId, tableId: 'A03', guests: 2 })).entityId
    const ref = { dayId, orderId }
    const first = await run({
      ...base(),
      ...ref,
      kind: 'add',
      version: 1,
      revision: 1,
      code: 'C12',
      choices: ['egg', 'white'],
    })
    const sent = await run({
      ...base(),
      ...ref,
      kind: 'send',
      version: 2,
      portionIds: [first.portionId!],
    })
    const planId = sent.checkId!
    const take = {
      ...base(),
      dayId,
      kind: 'takePayment',
      method: 'cash',
      shares: [{ billId: planId, principal: 1000 }],
      tip: 50,
      tendered: 1100,
      planId,
      quote: '3',
      scenario: 'success',
    } as const
    const command = { ...take, shares: [...take.shares] }
    const employee = async (c: Command) => execute(db, c, randomUUID(), 'relaxed', async () => {})
    expect(
      (await employee({ ...command, method: 'card', tip: null, tendered: 0, commandId: randomUUID() }))
        .ok,
    ).toBe(false)
    const result = await employee(command)
    expect(result).toMatchObject({ ok: true, result: { change: 50 } })
    expect(await employee(command)).toEqual(result)
    expect(await employee({ ...command, tip: 0 })).toMatchObject({
      ok: false,
      error: { code: 'COMMAND_MISMATCH' },
    })
    const current = async () => (await state()).orders.find((o) => o.id === orderId)!
    expect(
      (
        await employee({
          ...base(),
          ...ref,
          kind: 'cash',
          version: (await current()).version,
          checkId: planId,
          tendered: 1300,
        })
      ).ok,
    ).toBe(false)
    const last = {
      ...command,
      ...base(),
      shares: [{ billId: planId, principal: 295 }],
      tip: 0,
      tendered: 300,
      quote: String((await current()).version),
    }
    expect(await employee(last)).toMatchObject({ ok: true, result: { change: 5 } })
    for (const paymentId of [command.commandId, last.commandId])
      await run({ ...base(), dayId, kind: 'confirmCash', paymentId })
    await run({ ...base(), dayId, kind: 'closeDay' })
    expect((await state()).days[0]?.report).toMatchObject({
      due: 1295,
      net: 1345,
      m7: { tips: 50, net: 1345 },
    })
    const next = (await run({ ...base(), kind: 'openDay' })).entityId
    const refund = {
      ...base(),
      kind: 'adjustPayment',
      dayId: next,
      paymentId: command.commandId,
      revision: 1,
      action: 'refund',
      tip: 0,
      scenario: 'success',
      reason: 'return',
    } as const
    const request = { ...refund, shares: [{ billId: planId, principal: 200 }] }
    expect((await employee(request)).ok).toBe(false)
    expect((await employee({ ...request, approvedBy: 'Demo Chen' })).ok).toBe(true)
    await run({ ...base(), dayId: next, kind: 'closeDay' })
    expect((await state()).days.map((d) => d.report?.net)).toEqual([-200, 1345])
  } finally {
    await db.destroy()
  }
})
