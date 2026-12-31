import { expect, it } from 'vitest'
import { randomBytes } from 'node:crypto'
import { backup, restore } from '../src/platform/backup.ts'
import { identityKey } from '../src/modules/sessions/index.ts'
import { initContacts } from '../src/platform/contacts.ts'
import { m12 } from '../src/modules/m12/index.ts'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Command } from '@dinehalo/contracts'
import type { BusinessDayId } from '@dinehalo/domain-primitives'
import { m8 } from '../src/modules/m8/index.ts'
import { claimJob, recoverSending, carryPreview } from '../src/modules/kitchen/index.ts'
import { processChannel } from '../src/modules/billing/index.ts'
import { initialize } from '../src/platform/database.ts'
import { execute } from '../src/platform/commands.ts'
import { attachSimulation } from '../src/platform/simulation.ts'
import { snapshot } from '../src/queries.ts'
import { testDirectory } from './upgrade-fixture.ts'

it.each(['B', 'D'])(
  'M13 %s connects two tables to kitchen recovery, four bills, mixed tenders, tip and handover',
  async (scenario) => {
    const dir = join(testDirectory(), 'm7')
    mkdirSync(dir)
    const path = join(dir, 'store.sqlite')
    let db = await initialize(path)
    const lab = await attachSimulation(db, path)
    const id = () => crypto.randomUUID()
    const base = () => ({ actor: 'Demo Lin' as const, terminal: 'POS-01', commandId: id() })
    const state = () => db.transaction().execute((tx) => snapshot(tx, 'relaxed', true))
    const run = async (c: Command) => {
      const result = await execute(db, c, id(), 'relaxed', async () => {})
      if (!result.ok) throw Error(c.kind + ' ' + result.error.code)
      return result.result
    }
    try {
      const config = {
        stations: [
          { id: 'wok', mode: 'both', printers: ['P1'], warningMinutes: 10, overdueMinutes: 15 },
        ],
        printers: [
          { id: 'P1', kind: 'windows', address: 'mock', width: 80, language: 'both', large: false },
        ],
        rules: [{ id: 'default', station: 'wok', productId: 'pine-C12' }],
        autoReceipt: false,
      }
      await db
        .insertInto('kitchen_config')
        .values({ id: 1, version: 1, body: JSON.stringify(config) })
        .execute()
      const dayId = (await run({ ...base(), kind: 'openDay' })).entityId
      const ctx = { actor: 'Demo Lin', terminal: 'POS-01', role: 'manager' as const, requestId: id() }
      const view = async () =>
        (await m8(db, { action: 'view', day: dayId }, ctx)).body as {
          revision: number
          balances: { expected: number; difference: number; stage: string }[]
          guests: number
          net: number
          sealed: boolean
          payments: { id: string }[]
        }
      const shift = async (action: string, extra: object = {}, actor = 'Demo Lin') => {
        const revision = (await view()).revision
        const res = await m8(
          db,
          { action, id: id(), revision, account: 'A', day: dayId, ...extra },
          { ...ctx, actor, requestId: id() },
        )
        expect(res.status, JSON.stringify(res.body)).toBe(200)
      }
      await shift('open', { mode: 'station', owner: 'Demo Lin', amount: 10000 })
      await run({
        ...base(),
        dayId,
        kind: 'paymentDevice',
        deviceId: 'SIM-POS-01',
        diningAfter: true,
        quickAfter: false,
      })
      await run({ ...base(), kind: 'clearMode', mode: 'auto', version: (await state()).dining!.version })
      const orders: string[] = []
      for (const tableId of ['A03', 'A05']) {
        const orderId = (await run({ ...base(), dayId, kind: 'seat', tableId, guests: 2 })).entityId
        orders.push(orderId)
        const portionId = (
          await run({
            ...base(),
            dayId,
            orderId,
            kind: 'add',
            code: 'C12',
            choices: ['egg', orders.length === 1 ? 'white' : 'fried'],
            revision: 1,
            version: 1,
          })
        ).portionId!
        const send = {
          ...base(),
          dayId,
          orderId,
          kind: 'send' as const,
          version: 2,
          portionIds: [portionId],
        }
        expect(await run(send)).toEqual(await run(send))
        if (orders.length === 1)
          await run({
            ...base(),
            dayId,
            orderId,
            kind: 'editPortion',
            version: 3,
            portionId,
            choices: ['hot', 'white'],
            seatNo: null,
            reason: 'changed soup',
            approvedBy: 'Demo Chen',
          })
      }
      const interrupted = await db.transaction().execute((tx) => claimJob(tx, Date.now()))
      expect(interrupted).toBeTruthy()
      await db.transaction().execute(recoverSending)
      expect(
        (
          await db
            .selectFrom('kitchen_jobs')
            .where('id', '=', interrupted!.id)
            .select('status')
            .executeTakeFirstOrThrow()
        ).status,
      ).toBe('unknown')
      expect(await db.selectFrom('kitchen_work').select('id').execute()).toHaveLength(6)
      await run({
        ...base(),
        kind: 'mergeTables',
        dayId,
        targets: (await state()).dining!.sessions.map(({ sessionId, version, orderVersion }) => ({
          sessionId,
          version,
          orderVersion,
        })),
      })
      const s = await state()
      const portionIds = (await db.selectFrom('portions').select('id').execute()).map((p) => p.id)
      await run({
        ...base(),
        dayId,
        kind: 'saveSplit',
        targets: orders.map((orderId) => ({
          orderId,
          version: s.orders.find((o) => o.id === orderId)!.version,
        })),
        bills: Array.from({ length: 4 }, () => ({ portionIds: [] })),
        rules: [{ portionIds, method: 'equal', targets: [0, 1, 2, 3].map((bill) => ({ bill })) }],
        confirm: true,
      })
      const plan = (await state()).splits![0]!
      const cash = {
        ...base(),
        dayId,
        kind: 'takePayment' as const,
        planId: plan.id,
        quote: plan.quote!,
        shares: plan.bills.map((b) => ({ billId: b.id, principal: 500 })),
        method: 'cash' as const,
        tendered: 2000,
        tip: 0,
        scenario: 'success' as const,
      }
      expect(await run(cash)).toEqual(await run(cash))
      await run({ ...base(), dayId, kind: 'confirmCash', paymentId: cash.commandId })
      const card = {
        ...cash,
        ...base(),
        quote: (await state()).splits![0]!.quote!,
        shares: plan.bills.map((b) => ({ billId: b.id, principal: b.total - 500 })),
        method: 'card' as const,
        tendered: 0,
        tip: null,
      }
      await run(card)
      await processChannel(db, lab)
      const adjust = {
        ...base(),
        dayId,
        kind: 'adjustPayment' as const,
        action: 'tip' as const,
        revision: 1,
        paymentId: card.commandId,
        shares: [],
        tip: 150,
        scenario: 'success' as const,
      }
      await run(adjust)
      await processChannel(db, lab)
      await run({
        ...adjust,
        ...base(),
        action: 'refund',
        reason: 'guest credit',
        approvedBy: 'Demo Chen',
        revision: 2,
        tip: 0,
        shares: card.shares.slice(0, 2).map((s) => ({ ...s, principal: 175 })),
      })
      await processChannel(db, lab)
      await processChannel(db, lab)
      expect(await view()).toMatchObject({ net: 2540, guests: 4, balances: [{ expected: 12000 }] })
      if (scenario === 'D') {
        await identityKey(db, path)
        await initContacts(db, path)
        const key = randomBytes(32)
        const copy = await backup(path, join(dir, 'vault'), key)
        const start = Date.now()
        await db.destroy()
        const target = join(dir, 'replacement')
        const result = await restore(copy.file, target, key)
        db = await initialize(join(target, 'store.sqlite'), true)
        expect(result.cutoff).toBe(copy.cutoff)
        expect(result.lastPayment).toBeTruthy()
        const owner = { ...ctx, role: 'owner' as const }
        expect((await m12(db, { action: 'release', id: id() }, owner)).status).toBe(200)
        const receipt = await run(cash)
        expect(await run(cash)).toEqual(receipt)
        const paper = { action: 'paper', id: id(), value: 'D-001/' + cash.commandId }
        const accepted = await m12(db, paper, owner)
        expect(accepted.status).toBe(200)
        expect(await m12(db, paper, owner)).toEqual(accepted)
        expect((await m12(db, { ...paper, id: id() }, owner)).status).toBe(409)
        writeFileSync(
          '.local/test/m13-d.json',
          JSON.stringify({ ...result, elapsed: Date.now() - start, start }),
        )
      }
      await shift('counting')
      await shift('count', {
        notes: [
          { value: 10000, count: 1 },
          { value: 2000, count: 1 },
        ],
      })
      await shift('review')
      await shift('sign')
      await shift('accept', {}, 'Demo Chen')
      const kitchen = await db.transaction().execute((tx) => carryPreview(tx, dayId as BusinessDayId))
      const close = {
        ...base(),
        kind: 'closeDay' as const,
        dayId,
        ...(kitchen ? { kitchenReview: kitchen.token } : {}),
      }
      expect(await run(close)).toEqual(await run(close))
      const z = await view()
      expect(z).toMatchObject({
        sealed: true,
        guests: 4,
        net: 2540,
        balances: [{ stage: 'done', difference: 0 }],
      })
      expect(z.payments).toHaveLength(4)
      expect(await view()).toEqual(z)
    } finally {
      lab.close()
      await db.destroy()
    }
  },
)
