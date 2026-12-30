import type { Command, M7Op, M7State, Receipt } from '@dinehalo/contracts'
import type { BusinessDayId, PaymentId } from '@dinehalo/domain-primitives'
import { sql } from 'kysely'
import type { DB, Tx } from '../../platform/schema.ts'
import type { Simulation } from '../../platform/simulation.ts'
import { requireRule, Rejected } from '../../platform/errors.ts'
import { paymentSlip } from '../kitchen/index.ts'
import { applyPayment, paymentBills, voidPayment, assertVoidable } from './m7-bills.ts'
import { planPayment } from './m7-allocation.ts'
import { planAdjustment } from './m7-adjustment.ts'
import { decideChannelResult } from './m7-channel.ts'
import { openOp, effectiveTip, put, paymentState, readOps } from './m7-store.ts'
import { reviewChange } from './settlements.ts'

type Request = Extract<
  Command,
  { kind: 'takePayment' | 'adjustPayment' | 'paymentDevice' | 'paymentReview' }
>
function approval(c: Extract<Request, { kind: 'adjustPayment' | 'paymentReview' }>) {
  requireRule(c.approvedBy && c.reason?.trim(), 'APPROVAL_REQUIRED')
}
function device(state: M7State, terminal: string) {
  const id = state.devices[terminal]
  requireRule(state.simulation && id, 'FORBIDDEN')
  requireRule(!state.ops.some((o) => o.deviceId === id && openOp(o)), 'PAID_LOCK')
  return id
}
async function complete(tx: Tx, op: M7Op, at: string, simulation: boolean) {
  const day = op.dayId as BusinessDayId
  if (op.action === 'charge') {
    const id = await applyPayment(tx, day, op, at)
    if (id) op.settlementId = id
  } else if (op.action === 'void') {
    const original = (await readOps(tx)).find((o) => o.id === op.paymentId)
    requireRule(original, 'NOT_FOUND')
    await voidPayment(tx, day, original, op.id)
  }
  op.status = 'succeeded'
  await put(tx, op)
  await paymentSlip(tx, op, Date.parse(at), simulation)
}

export async function paymentCommand(
  tx: Tx,
  day: BusinessDayId,
  c: Request,
  at: string,
): Promise<Receipt & { diningChange: object; orderTransition: string }> {
  const state = await paymentState(tx, day)
  const { ops, simulation } = state
  if (c.kind === 'paymentDevice') {
    requireRule(simulation, 'FORBIDDEN')
    requireRule(
      !Object.entries(state.devices).some(([k, v]) => k !== c.terminal && v === c.deviceId),
      'INVALID_STATE',
    )
    requireRule(!ops.some((o) => openOp(o) && o.terminal === c.terminal), 'PAID_LOCK')
    for (const [key, value] of [
      [c.terminal, c.deviceId],
      ['diningAfter', String(c.diningAfter)],
      ['quickAfter', String(c.quickAfter)],
    ] as const) {
      await tx
        .insertInto('m7_config')
        .values({ key, value })
        .onConflict((oc) => oc.column('key').doUpdateSet({ value }))
        .execute()
    }
    return {
      entityId: c.deviceId,
      orderTransition: 'payment settings',
      diningChange: { diningAfter: c.diningAfter, quickAfter: c.quickAfter },
    }
  }
  if (c.kind === 'paymentReview') {
    approval(c)
    const op = ops.find((o) => o.id === c.operationId)
    requireRule(
      simulation &&
        op &&
        op.dayId === day &&
        op.method === 'card' &&
        op.status === 'pending' &&
        !(op.scenario === 'lost' && c.result === 'notApplied') &&
        !op.resolution,
      'INVALID_STATE',
    )
    await put(tx, { ...op, resolution: c.result })
    return {
      entityId: op.id,
      orderTransition: 'request channel evidence',
      diningChange: { requested: c.result },
    }
  }
  const base = {
    id: c.commandId,
    dayId: day,
    terminal: c.terminal,
    actor: c.actor ?? 'Demo Lin',
    at,
    scenario: c.scenario,
  }
  let op: M7Op
  if (c.kind === 'takePayment') {
    const card = c.method === 'card'
    const deviceId = card ? device(state, c.terminal) : ''
    const { bills, orderIds, dining } = await paymentBills(tx, day, c)
    requireRule(
      (c.tip === null) === (card && (dining ? state.diningAfter : state.quickAfter)),
      'INVALID_STATE',
    )
    requireRule(card ? c.tendered === 0 : c.scenario === 'success', 'INVALID')
    const payment = planPayment(bills, c.shares, {
      method: c.method,
      tip: c.tip ?? 0,
      tendered: c.tendered,
    })
    if (!card) await reviewChange(tx, payment.change, c.reviewed)
    op = {
      ...base,
      paymentId: c.commandId,
      action: 'charge',
      method: c.method,
      status: 'queued',
      deviceId,
      shares: c.shares,
      orderIds,
      planId: c.planId,
      quote: c.quote,
      tip: c.tip,
      amount: payment.total,
      tendered: c.tendered,
      change: payment.change,
    }
  } else {
    const original = ops.find(
      (o) => o.id === c.paymentId && o.action === 'charge' && o.status === 'succeeded',
    )
    requireRule(original, 'NOT_FOUND')
    const related = ops.filter((o) => o.paymentId === original.id)
    requireRule(related.length === c.revision, 'VERSION_CONFLICT')
    requireRule(
      !related.some((o) => openOp(o) || (o.action === 'void' && o.status === 'succeeded')),
      'PAID_LOCK',
    )
    requireRule(
      c.action === 'refund' || (!c.shares.length && (c.action !== 'void' || c.tip === 0)),
      'INVALID',
    )
    const refunds = related.filter((o) => o.action === 'refund' && o.status === 'succeeded')
    const action =
      c.action === 'refund'
        ? {
            kind: 'refund' as const,
            tip: c.tip,
            principal: c.shares.map((s) => ({ billId: s.billId, amount: s.principal })),
          }
        : c.action === 'void'
          ? { kind: 'void' as const }
          : { kind: 'tip' as const, amount: c.tip }
    if (c.action === 'void') await assertVoidable(tx, day, original)
    let planned
    try {
      planned = planAdjustment(
        {
          method: original.method,
          paymentDayId: original.dayId,
          ended: false,
          state: 'settled',
          tip: effectiveTip(ops, original),
          refundedTip: refunds.reduce((n, o) => n + (o.tip ?? 0), 0),
          allocations: original.shares.map((s) => ({
            billId: s.billId,
            paid: s.principal,
            refunded: refunds.reduce(
              (n, r) => n + (r.shares.find((p) => p.billId === s.billId)?.principal ?? 0),
              0,
            ),
          })),
        },
        action,
        day,
      )
    } catch (e) {
      if (e instanceof RangeError) throw new Rejected('INVALID')
      throw e
    }
    if (planned.needsApproval) approval(c)
    const card = original.method === 'card'
    requireRule(card || c.scenario === 'success', 'INVALID')
    const deviceId = card ? device(state, c.terminal) : ''
    op = {
      ...base,
      deviceId,
      method: original.method,
      status: 'queued',
      paymentId: original.id,
      action: c.action,
      shares: c.action === 'void' ? original.shares : c.shares,
      tip: c.tip,
      orderIds: original.orderIds,
      planId: original.planId,
      quote: original.quote,
      amount: planned.delta,
      tendered: 0,
      change: 0,
      ...(c.approvedBy ? { approvedBy: c.approvedBy } : {}),
      ...(c.reason ? { reason: c.reason.trim() } : {}),
    }
  }
  if (op.method === 'cash') await complete(tx, op, at, simulation)
  else await put(tx, op)
  return {
    entityId: op.id,
    paymentId: op.paymentId as PaymentId,
    change: op.change,
    orderTransition: op.action + ' ' + op.status,
    diningChange: {
      orderIds: op.orderIds,
      shares: op.shares,
      amount: op.amount,
      method: op.method,
      tip: op.tip,
      device: op.deviceId,
    },
  }
}

// Claim durably before sending. Once claimed, only query the same provider reference.
export async function processChannel(db: DB, lab: Simulation) {
  const rows = await db
    .selectFrom('m7_ops')
    .select('body')
    .where(sql<boolean>`json_extract(body,'$.status') in ('queued','pending')`)
    .execute()
  let changed = false
  for (const row of rows) {
    const op = JSON.parse(row.body) as M7Op
    const send = op.status === 'queued'
    const ref = { operationId: op.id, deviceId: op.deviceId, currency: 'USD', amount: op.amount }
    if (send) {
      op.status = 'pending'
      await db.transaction().execute((tx) => put(tx, op))
      changed = true
    }
    const resolved = op.resolution ? lab.resolve(op.id, op.resolution) : false
    const outcome = send ? lab.send(ref, op.scenario) : lab.query(op.id)
    const decision = decideChannelResult({ ...ref, status: 'pending' }, outcome)
    if (decision === 'queryOriginal' && !op.resolution) continue
    const at = new Date().toISOString()
    const event = {
      command_id: op.id,
      request_id: 'channel-' + op.id,
      day_id: op.dayId as BusinessDayId,
      at,
      actor: op.actor,
      terminal: op.terminal,
      kind: op.action === 'charge' ? ('takePayment' as const) : ('adjustPayment' as const),
      entity_id: op.id,
    }
    try {
      await db.transaction().execute(async (tx) => {
        const current = await tx
          .selectFrom('m7_ops')
          .select('body')
          .where('id', '=', op.id)
          .executeTakeFirstOrThrow()
        if ((JSON.parse(current.body) as M7Op).status !== 'pending') return
        delete op.resolution
        if (decision === 'apply') await complete(tx, op, at, true)
        else {
          if (decision === 'release') op.status = 'notApplied'
          if (decision === 'review') op.status = 'review'
          await put(tx, op)
        }
        await tx
          .insertInto('audit')
          .values({
            ...event,
            outcome: 'success',
            detail: JSON.stringify({ channel: outcome, resolved, decision, paymentId: op.paymentId }),
          })
          .execute()
      })
      changed = true
    } catch (error) {
      await db
        .insertInto('audit')
        .values({ ...event, outcome: 'failure', detail: 'payment result rollback' })
        .execute()
      throw error
    }
  }
  return changed
}

// A queued request has never crossed the durable claim boundary. Never present
// the previous guest's request automatically after a Store Core restart.
export async function recoverQueued(tx: Tx) {
  for (const op of await readOps(tx)) {
    if (op.status !== 'queued') continue
    await put(tx, { ...op, status: 'notApplied' })
    await tx
      .insertInto('audit')
      .values({
        command_id: op.id,
        request_id: 'restart-' + op.id,
        day_id: op.dayId as BusinessDayId,
        at: new Date().toISOString(),
        actor: op.actor,
        terminal: op.terminal,
        kind: op.action === 'charge' ? 'takePayment' : 'adjustPayment',
        entity_id: op.id,
        outcome: 'success',
        detail: JSON.stringify({ channel: 'not sent', decision: 'release' }),
      })
      .execute()
  }
}
