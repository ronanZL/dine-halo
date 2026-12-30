import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { sql } from 'kysely'
import { expect, it, vi } from 'vitest'
import type { Command, Scenario } from '@dinehalo/contracts'
import { processChannel } from '../src/modules/billing/index.ts'
import { execute } from '../src/platform/commands.ts'
import { initialize } from '../src/platform/database.ts'
import { attachSimulation, checkSimulationPath } from '../src/platform/simulation.ts'
import { snapshot } from '../src/queries.ts'
import { createServer } from '../src/server.ts'
import { ok, testDirectory } from './upgrade-fixture.ts'

const base = (terminal = 'POS-01') => ({ commandId: randomUUID(), terminal })

async function fixture() {
  const dir = join(testDirectory(), 'm7')
  mkdirSync(dir)
  const path = join(dir, 'store.sqlite')
  let db = await initialize(path)
  let lab = await attachSimulation(db, path)
  const close = async () => {
    lab.close()
    await db.destroy()
  }
  const restart = async (runWorker = false) => {
    await close()
    if (runWorker) {
      const app = await createServer({ dbPath: path, store: true, simulation: true })
      await app.close()
    }
    checkSimulationPath(path, true)
    db = await initialize(path, true)
    lab = await attachSimulation(db, path)
  }
  const state = () => db.transaction().execute((tx) => snapshot(tx, 'relaxed', true))
  const employee = (command: Command) => execute(db, command, randomUUID(), 'relaxed', async () => {})
  const accept = async (command: Command) => {
    const result = await employee(command)
    if (!result.ok) throw Error(result.error.code)
    return result.result
  }
  const dayId = (await ok(db, { ...base(), kind: 'openDay' })).entityId
  for (const terminal of ['POS-01', 'POS-02']) {
    await accept({
      ...base(terminal),
      kind: 'paymentDevice',
      dayId,
      deviceId: 'SIM-' + terminal,
      diningAfter: true,
      quickAfter: false,
    })
  }
  const orderId = (await ok(db, { ...base(), kind: 'seat', dayId, guests: 2, tableId: 'A03' })).entityId
  const ref = { orderId, dayId }
  const portionIds: string[] = []
  for (const choices of [
    ['egg', 'white'],
    ['hot', 'fried'],
  ]) {
    const item = await ok(db, {
      ...base(),
      ...ref,
      kind: 'add',
      version: 1 + portionIds.length,
      code: 'C12',
      revision: 1,
      choices,
    })
    portionIds.push(item.portionId!)
  }
  const sent = await ok(db, { ...base(), ...ref, kind: 'send', version: 3, portionIds })
  const planId = sent.checkId!
  const order = async () => (await state()).orders.find((o) => o.id === orderId)!
  const pay = async (principal: number, scenario: Scenario, method: 'cash' | 'card' = 'card') => ({
    ...base(),
    dayId,
    kind: 'takePayment' as const,
    method,
    planId,
    scenario,
    quote: String((await order()).version),
    shares: [{ billId: planId, principal }],
    tendered: method === 'cash' ? principal : 0,
    tip: method === 'cash' ? 0 : null,
  })
  const review = (operationId: string, result: 'succeeded' | 'notApplied') => ({
    ...base(),
    kind: 'paymentReview' as const,
    dayId,
    operationId,
    result,
    approvedBy: 'Demo Chen',
    reason: 'Simulated provider response',
  })
  return {
    accept,
    employee,
    pay,
    review,
    dayId,
    planId,
    order,
    restart,
    close,
    channel: () => processChannel(db, lab),
    sends: () => vi.spyOn(lab, 'send'),
    audits: (id: string) =>
      db
        .selectFrom('audit')
        .select('outcome')
        .where('command_id', '=', id)
        .where('request_id', '=', 'channel-' + id)
        .orderBy('seq')
        .execute(),
    mismatch: (operationId: string) =>
      lab.send({ operationId, deviceId: 'SIM-POS-01', currency: 'USD', amount: 740 }, 'success'),
    evidence: (id: string) => lab.query(id),
    state,
    ledger: async () => (await state()).m7!,
    receipts: () => db.selectFrom('kitchen_jobs').select('id').where('kind', '=', 'receipt').execute(),
    inject: () =>
      sql`CREATE TRIGGER fail_settlement BEFORE UPDATE ON m7_ops
      WHEN json_extract(NEW.body, '$.status')='succeeded'
      BEGIN SELECT RAISE(ABORT,'settlement interrupted'); END`.execute(db),
    repair: () => sql`DROP TRIGGER fail_settlement`.execute(db),
  }
}

it('F01 F03 F05 takes mixed tender once, keeping the unknown amount locked across terminals', async () => {
  const f = await fixture()
  try {
    await f.accept(await f.pay(2000, 'success', 'cash'))
    const card = await f.pay(740, 'late')
    const original = await f.accept(card)
    await f.channel()
    expect((await f.ledger()).totals).toMatchObject({ cash: 2000, card: 0, net: 2000 })
    expect(f.evidence(card.commandId)).toMatchObject({ status: 'succeeded', amount: 740 })
    const retry = { ...(await f.pay(740, 'success', 'cash')), ...base('POS-02') }
    expect((await f.employee(retry)).ok).toBe(false)
    await f.restart(true)
    expect((await f.ledger()).totals.card).toBe(740)
    await f.channel()
    await f.channel()
    expect(await f.accept(card)).toEqual(original)
    const ledger = await f.ledger()
    expect(ledger.totals).toMatchObject({ cash: 2000, card: 740, net: 2740 })
    expect(ledger.ops).toHaveLength(2)
    expect((await f.order()).status).toBe('paid')
    expect(await f.receipts()).toHaveLength(2)
  } finally {
    await f.close()
  }
})

it('D01 D02 F05 only the unreserved remainder is available on a second reader', async () => {
  const f = await fixture()
  try {
    expect(
      (
        await f.employee({
          ...base('POS-02'),
          dayId: f.dayId,
          kind: 'paymentDevice',
          deviceId: 'SIM-POS-01',
          diningAfter: true,
          quickAfter: false,
        })
      ).ok,
    ).toBe(false)
    const card = await f.pay(2000, 'timeout')
    expect((await f.employee({ ...card, ...base('POS-03') })).ok).toBe(false)
    await f.accept(card)
    expect((await f.employee({ ...card, ...base('POS-02') })).ok).toBe(false)
    await f.channel()
    const rest = await f.pay(740, 'success')
    expect((await f.employee(rest)).ok).toBe(false)
    await f.accept({ ...rest, ...base('POS-02') })
    await f.channel()
    expect((await f.ledger()).totals.net).toBe(740)
    await f.accept(f.review(card.commandId, 'succeeded'))
    await f.channel()
    expect((await f.ledger()).totals.net).toBe(2740)
    expect((await f.order()).status).toBe('paid')
  } finally {
    await f.close()
  }
})

it('F04 mismatched provider amount is isolated across restart without changing the balance', async () => {
  const f = await fixture()
  try {
    const card = await f.pay(2740, 'success')
    await f.accept(card)
    f.mismatch(card.commandId)
    await f.channel()
    await f.restart()
    await f.channel()
    const ledger = await f.ledger()
    expect(ledger.ops[0]?.status).toBe('review')
    expect(ledger.totals.net).toBe(0)
    expect((await f.employee(await f.pay(2740, 'success', 'cash'))).ok).toBe(false)
    expect(await f.receipts()).toHaveLength(0)
  } finally {
    await f.close()
  }
})

it('F02 D03 requires a definitive provider response and allows a new operation after release', async () => {
  const f = await fixture()
  try {
    const card = await f.pay(2740, 'timeout')
    await f.accept(card)
    await f.channel()
    await f.restart()
    await f.channel()
    expect((await f.ledger()).totals.net).toBe(0)
    expect((await f.employee(await f.pay(2740, 'success'))).ok).toBe(false)
    const review = f.review(card.commandId, 'notApplied')
    expect((await f.employee({ ...review, ...base(), approvedBy: '' })).ok).toBe(false)
    await f.accept(review)
    await f.channel()
    expect((await f.ledger()).ops[0]?.status).toBe('notApplied')
    await f.accept(await f.pay(2740, 'success'))
    await f.channel()
    expect((await f.ledger()).totals.net).toBe(2740)
  } finally {
    await f.close()
  }
})

it('F06 a crash after claiming an operation only permits queries, even with no provider record', async () => {
  const f = await fixture()
  try {
    const card = await f.pay(2740, 'success')
    await f.accept(card)
    f.sends().mockImplementationOnce(() => {
      throw Error('power loss before response')
    })
    await expect(f.channel()).rejects.toThrow('power loss before response')
    await f.restart()
    const sends = f.sends()
    await f.channel()
    expect(sends).not.toHaveBeenCalled()
    expect(f.evidence(card.commandId)).toEqual({ status: 'notFound' })
    expect((await f.ledger()).ops[0]?.status).toBe('pending')
    expect((await f.employee(await f.pay(2740, 'success', 'cash'))).ok).toBe(false)
  } finally {
    await f.close()
  }
})

it('F07 rolls back a partial local write after provider success and only queries on restart', async () => {
  const f = await fixture()
  try {
    const card = await f.pay(2740, 'success')
    await f.accept(card)
    await f.inject()
    await expect(f.channel()).rejects.toThrow('settlement interrupted')
    expect(f.evidence(card.commandId)).toMatchObject({ status: 'succeeded' })
    expect((await f.ledger()).totals.net).toBe(0)
    expect(await f.receipts()).toHaveLength(0)
    expect((await f.order()).status).not.toBe('paid')
    expect(await f.audits(card.commandId)).toEqual([{ outcome: 'failure' }])
    await f.repair()
    await f.restart()
    const sends = f.sends()
    await f.channel()
    expect(sends).not.toHaveBeenCalled()
    expect((await f.ledger()).totals.net).toBe(2740)
    expect(await f.receipts()).toHaveLength(1)
    expect(await f.audits(card.commandId)).toEqual([{ outcome: 'failure' }, { outcome: 'success' }])
  } finally {
    await f.close()
  }
})

it.each(['tip', 'void', 'refund'] as const)(
  'F10 recovers a late %s by its own reference',
  async (action) => {
    const f = await fixture()
    try {
      const payment = await f.pay(1000, 'success')
      await f.accept(payment)
      await f.channel()
      if (action === 'refund') {
        await f.accept({
          ...base(),
          kind: 'adjustPayment',
          paymentId: payment.commandId,
          dayId: f.dayId,
          action: 'tip',
          tip: 0,
          revision: 1,
          shares: [],
          scenario: 'success',
        })
        await f.channel()
      }
      const correction = {
        ...base(),
        kind: 'adjustPayment' as const,
        paymentId: payment.commandId,
        dayId: f.dayId,
        revision: action === 'refund' ? 2 : 1,
        action,
        tip: action === 'tip' ? 100 : 0,
        shares: action === 'refund' ? [{ billId: f.planId, principal: 200 }] : [],
        reason: 'Adjustment test',
        approvedBy: 'Demo Chen',
        scenario: 'late' as const,
      }
      await f.accept(correction)
      await f.channel()
      expect((await f.ledger()).totals.net).toBe(1000)
      expect(f.evidence(correction.commandId)).toMatchObject({ status: 'succeeded' })
      expect(
        (await f.employee({ ...correction, ...base(), revision: correction.revision + 1 })).ok,
      ).toBe(false)
      await f.restart()
      await f.channel()
      await f.channel()
      const ledger = await f.ledger()
      expect(ledger.totals.net).toBe({ tip: 1100, void: 0, refund: 800 }[action])
      expect(ledger.ops.filter((o) => o.id === correction.commandId)).toHaveLength(1)
    } finally {
      await f.close()
    }
  },
)

it('C02 C03 prevents closing with outstanding tips or unresolved refunds and seals mixed proceeds once', async () => {
  const f = await fixture()
  try {
    const dayId = f.dayId
    const cash = await f.pay(2000, 'success', 'cash')
    await f.accept(cash)
    await f.accept({ ...base(), dayId, kind: 'confirmCash', paymentId: cash.commandId })
    const card = await f.pay(740, 'success')
    await f.accept(card)
    await f.channel()
    const close = () => ({
      kind: 'closeDay' as const,
      dayId,
      ...base(),
      clear: [] as { sessionId: string; version: number }[],
    })
    const current = await f.state()
    const waiting = current.dining!.sessions
    const request = {
      ...close(),
      revision: current.closing!.revision,
      ...(waiting.length
        ? { clear: waiting.map((w) => ({ sessionId: w.sessionId, version: w.version })) }
        : {}),
    }
    const command = async () => ({
      ...request,
      ...base(),
      revision: (await f.state()).closing!.revision,
    })
    expect((await f.employee(await command())).ok).toBe(false)
    const tip = {
      ...base(),
      dayId,
      kind: 'adjustPayment' as const,
      paymentId: card.commandId,
      revision: 1,
      action: 'tip' as const,
      tip: 150,
      shares: [],
      scenario: 'success' as const,
    }
    await f.accept(tip)
    await f.channel()
    const refund = {
      ...tip,
      ...base(),
      revision: 2,
      tip: 0,
      action: 'refund' as const,
      shares: [{ billId: f.planId, principal: 350 }],
      scenario: 'lost' as const,
      approvedBy: 'Demo Chen',
      reason: 'Correction',
    }
    await f.accept(refund)
    await f.channel()
    expect((await f.employee(await command())).ok).toBe(false)
    await f.accept(f.review(refund.commandId, 'succeeded'))
    await f.channel()
    const expected = { cash: 2000, card: 740, tips: 150, refunds: 350, net: 2540 }
    expect((await f.ledger()).totals).toMatchObject(expected)
    await f.accept(await command())
    await f.restart()
    expect((await f.state()).days[0]?.report).toMatchObject({
      net: 2540,
      due: 2740,
      m7: expected,
      metrics: { payments: 2 },
    })
  } finally {
    await f.close()
  }
})

it('F06 does not present an unclaimed reader charge to the next guest after restarting', async () => {
  const f = await fixture()
  try {
    const card = await f.pay(2740, 'success')
    await f.accept(card)
    await f.restart(true)
    expect(f.evidence(card.commandId)).toEqual({ status: 'notFound' })
    expect((await f.ledger()).ops[0]?.status).toBe('notApplied')
    await f.accept(await f.pay(2740, 'success', 'cash'))
  } finally {
    await f.close()
  }
})

it('T02 C01 quick pickup preserves the pickup queue and holds only principal until a pre-tip card settles', async () => {
  const f = await fixture()
  try {
    const { dayId } = f
    const order = await f.accept({
      ...base(),
      kind: 'quick',
      mode: 'toGo',
      dayId,
      code: 'D12',
      revision: 1,
      choices: [],
    })
    const ref = { orderId: order.entityId, dayId }
    const sent = await f.accept({
      ...base(),
      ...ref,
      kind: 'send',
      version: 1,
      portionIds: [order.portionId!],
    })
    const current = async () => (await f.state()).orders.find((o) => o.id === order.entityId)!
    const bill = sent.checkId!
    const due = (await current()).check!.due
    const pay = async (principal: number) => ({
      ...(await f.pay(principal, 'success')),
      planId: bill,
      shares: [{ billId: bill, principal }],
      quote: String((await current()).version),
      tip: 100,
    })
    const first = await pay(due - 1)
    await f.accept(first)
    await f.channel()
    expect(f.evidence(first.commandId)).toMatchObject({ amount: due + 99 })
    expect((await current()).status).toBe('sent')
    expect((await f.employee(await pay(2))).ok).toBe(false)
    await f.accept({ ...(await pay(1)), tip: 0 })
    await f.channel()
    expect((await current()).status).toBe('paid')
    expect((await current()).collection?.queued).toBeTruthy()
    expect(
      (
        await f.employee({
          ...base(),
          ...ref,
          kind: 'pickup',
          version: (await current()).version,
          step: 'collect',
        })
      ).ok,
    ).toBe(false)
    expect((await f.ledger()).totals).toMatchObject({ card: due, tips: 100, net: due + 100 })
  } finally {
    await f.close()
  }
})
