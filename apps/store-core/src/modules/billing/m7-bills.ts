import type { Command, M7Op, Settlement, SplitBill } from '@dinehalo/contracts'
import type { BusinessDayId, CheckId, OrderId } from '@dinehalo/domain-primitives'
import type { Tx } from '../../platform/schema.ts'
import { requireRule } from '../../platform/errors.ts'
import { afterOrder, locations } from '../dining/index.ts'
import { guardVoid, locked, rotate } from './balances.ts'
import { balances, readOps } from './m7-store.ts'
import { fixedRules, inspectBills, postBills } from './settlements.ts'
import { advance, splitState, writePlan } from './splits.ts'
import { recordWhole, verifyWholeCheck } from './whole.ts'

type Charge = Extract<Command, { kind: 'takePayment' }>

// Only the still-open principal is eligible. Refunds never make an order payable again.
async function locks(tx: Tx, id: OrderId, ops: M7Op[]) {
  const check = await tx.selectFrom('checks').where('order_id', '=', id).select('id').executeTakeFirst()
  const whole = !!check && locked(ops, check.id)
  const plan = (await splitState(tx)).splits.find((p) => p.orderIds.includes(id))
  const bills =
    plan?.bills.filter((b) => locked(ops, b.id) && check && b.sourceCheckIds.includes(check.id)) ?? []
  return { whole, bills, plan }
}

export async function hasPaymentLock(tx: Tx, id: OrderId) {
  const { whole, bills } = await locks(tx, id, await readOps(tx))
  return whole || bills.length > 0
}

function includes(b: SplitBill, id: string) {
  return b.portionIds.includes(id) || b.pieces?.some((p) => p.portionId === id)
}

export async function guardPaymentEdit(tx: Tx, c: Command) {
  if (!('orderId' in c)) return
  const ops = await readOps(tx)
  if (!ops.length) return
  const id = c.orderId as OrderId
  guardVoid(ops, [id])
  const { whole, bills, plan } = await locks(tx, id, ops)
  requireRule(!whole, 'PAID_LOCK')
  if (c.kind === 'add' && plan)
    requireRule(!plan.bills.some((b) => balances(ops, b.id).pending > 0), 'PAID_LOCK')
  if (!bills.length) return
  if ('portionId' in c && c.portionId) {
    const portion = c.portionId
    requireRule(!bills.some((b) => includes(b, portion)), 'PAID_LOCK')
    return
  }
  if (c.kind === 'discount' && c.billId) {
    const bill = plan?.bills.find((b) => b.id === c.billId)
    requireRule(bill && !bills.includes(bill), 'PAID_LOCK')
    return
  }
  requireRule(c.kind === 'send', 'PAID_LOCK')
}

async function wholeBill(tx: Tx, day: BusinessDayId, id: string) {
  const row = await tx
    .selectFrom('checks as c')
    .innerJoin('orders as o', 'o.id', 'c.order_id')
    .innerJoin('sessions as s', 's.id', 'o.session_id')
    .leftJoin('split_orders as sp', 'sp.order_id', 'o.id')
    .leftJoin(locations(tx), 'a.session_id', 'o.session_id')
    .leftJoin('quick_sessions as q', 'q.session_id', 's.id')
    .where('s.day_id', '=', day)
    .where('s.completed', 'is', null)
    .where('c.id', '=', id as CheckId)
    .where('c.status', '=', 'open')
    .where('o.status', '=', 'sent')
    .select(['o.id', 'o.version', 'o.session_id', 'sp.plan_id', 'c.due', 'a.table_id', 'q.mode'])
    .executeTakeFirst()
  if (!row) return
  requireRule(!row.plan_id, 'SPLIT_LINKED')
  requireRule(row.table_id || row.mode, 'INVALID_STATE')
  await verifyWholeCheck(tx, row.id)
  const pending = await tx
    .selectFrom('items as i')
    .innerJoin('portions as p', 'i.id', 'p.item_id')
    .leftJoin('shared_portions as sp', 'sp.portion_id', 'p.id')
    .where('i.order_id', '=', row.id)
    .where('p.status', '!=', 'cancelled')
    .select(['p.status', 'sp.portion_id', 'sp.resolved'])
    .execute()
  requireRule(pending.length && pending.every((p) => p.status === 'sent'), 'UNSENT')
  requireRule(!pending.some((p) => p.portion_id && !p.resolved), 'GROUP_BLOCKED')
  const swap = await tx
    .selectFrom('swaps')
    .where('order_id', '=', row.id)
    .where('replacement', 'is', null)
    .select('original')
    .executeTakeFirst()
  requireRule(!swap, 'WHOLE_SET')
  return row
}

export async function paymentBills(tx: Tx, day: BusinessDayId, c: Charge) {
  const ops = await readOps(tx)
  const bills = new Map<string, { due: number; paid: number; pending: number }>()
  const whole = await wholeBill(tx, day, c.planId)
  if (whole) {
    requireRule(String(whole.version) === c.quote, 'VERSION_CONFLICT')
    requireRule(c.shares.length === 1 && c.shares[0]!.billId === c.planId, 'INVALID_SPLIT')
    guardVoid(ops, [whole.id])
    bills.set(c.planId, { due: whole.due, ...balances(ops, c.planId) })
    await advance(tx, [whole.id])
    return { bills, orderIds: [whole.id], dining: !whole.mode }
  }
  const prepared = await inspectBills(
    tx,
    day,
    c.planId,
    c.quote,
    c.shares.map((s) => s.billId),
  )
  guardVoid(ops, prepared.ids)
  const affected = new Set<OrderId>()
  for (const b of prepared.details) {
    if (!prepared.selected.has(b.id)) continue
    bills.set(b.id, { due: b.total, ...balances(ops, b.id) })
    for (const line of b.lines) affected.add(line.orderId as OrderId)
  }
  await rotate(tx, c.planId)
  await advance(tx, prepared.ids)
  return { bills, orderIds: [...affected], dining: true }
}

// Only full bills enter M4's settlement projection. The operation ledger owns tender and tips.
export async function applyPayment(tx: Tx, day: BusinessDayId, op: M7Op, at: string) {
  const ops = (await readOps(tx)).filter((o) => o.id !== op.id)
  const full = (billId: string, due: number) => {
    const { paid, pending } = balances(ops, billId)
    const share = op.shares.find((s) => s.billId === billId)
    requireRule(share && share.principal <= due - paid - pending, 'PAID_LOCK')
    return share.principal === due - paid
  }
  const whole = await wholeBill(tx, day, op.planId)
  if (whole) {
    await advance(tx, [whole.id])
    if (!full(op.planId, whole.due)) return
    const { paymentId } = await recordWhole(
      tx,
      whole.id,
      {
        actor: op.actor,
        checkId: op.planId,
        tendered: whole.due,
      },
      at,
      whole.table_id,
    )
    await tx.updateTable('orders').set({ status: 'paid' }).where('id', '=', whole.id).execute()
    await afterOrder(tx, whole.session_id, at, true)
    return paymentId
  }
  const plan = (await splitState(tx)).splits.find((p) => p.id === op.planId)
  requireRule(plan, 'INVALID_STATE')
  const billIds = op.shares.flatMap((s) => {
    const bill = plan.bills.find((b) => b.id === s.billId)
    requireRule(bill, 'PAID_LOCK')
    return full(bill.id, bill.total) ? [bill.id] : []
  })
  await rotate(tx, plan.id)
  if (!billIds.length) {
    await advance(tx, plan.orderIds as OrderId[])
    return
  }
  const current = (await splitState(tx)).splits.find((p) => p.id === op.planId)!
  const prepared = await inspectBills(tx, day, plan.id, current.quote, billIds)
  const result = await postBills(
    tx,
    day,
    {
      commandId: op.id,
      terminal: op.terminal,
      actor: op.actor,
      billIds,
      tendered: prepared.paid,
      quote: current.quote,
    },
    at,
    prepared,
  )
  return result.paymentId
}

export async function assertVoidable(tx: Tx, day: BusinessDayId, op: M7Op) {
  requireRule(day === op.dayId && op.orderIds.length > 0, 'INVALID_STATE')
  const rows = await tx
    .selectFrom('orders as o')
    .innerJoin('sessions as s', 'o.session_id', 's.id')
    .where('s.day_id', '=', day)
    .where('s.completed', 'is', null)
    .where('o.status', '=', 'sent')
    .where('o.id', 'in', op.orderIds as OrderId[])
    .select('o.id')
    .execute()
  requireRule(rows.length === op.orderIds.length, 'INVALID_STATE')
  // Validate the destination before asking a device to void a settled allocation.
  const closed = await tx
    .selectFrom('paid_bills')
    .where(
      'bill_id',
      'in',
      op.shares.map((s) => s.billId),
    )
    .select('bill_id')
    .executeTakeFirst()
  if (closed)
    requireRule(
      (await splitState(tx)).splits.some((p) => op.orderIds.every((id) => p.orderIds.includes(id))),
      'INVALID_STATE',
    )
  const ops = await readOps(tx)
  requireRule(
    !ops.some(
      (o) =>
        o.action === 'charge' &&
        o.status !== 'succeeded' &&
        o.status !== 'notApplied' &&
        o.orderIds.some((id) => op.orderIds.includes(id)),
    ),
    'PAID_LOCK',
  )
}

// Remove only the paid projection of a reopened bill. Preserve its original operation and split revisions.
export async function voidPayment(tx: Tx, day: BusinessDayId, op: M7Op, commandId: string) {
  await assertVoidable(tx, day, op)
  const ids = op.orderIds as OrderId[]
  const billIds = op.shares.map((s) => s.billId)
  const closed = await tx.selectFrom('paid_bills').where('bill_id', 'in', billIds).selectAll().execute()
  const plan = (await splitState(tx)).splits.find((p) => ids.every((id) => p.orderIds.includes(id)))
  if (closed.length) {
    requireRule(plan, 'INVALID_STATE')
    const bills = [...plan.bills]
    const restored = new Set<string>()
    for (const row of closed) {
      const { lines, ...bill } = JSON.parse(row.detail) as Settlement['bills'][number]
      requireRule(
        lines.every((l) => plan.orderIds.includes(l.orderId)),
        'INVALID_STATE',
      )
      const index = bills.length
      if (bill.pieces)
        bill.pieces = bill.pieces.map((p) => {
          restored.add(p.portionId)
          return { ...p, bill: index }
        })
      bills.push(bill)
      await tx.deleteFrom('paid_lines').where('bill_id', '=', bill.id).execute()
      await tx.deleteFrom('paid_bills').where('bill_id', '=', bill.id).execute()
    }
    for (const id of new Set(closed.map((b) => b.settlement_id))) {
      const remaining = await tx
        .selectFrom('paid_bills as pb')
        .innerJoin('paid_lines as pl', 'pl.bill_id', 'pb.bill_id')
        .where('pb.settlement_id', '=', id)
        .select('pl.total')
        .execute()
      const total = remaining.reduce((sum, l) => sum + l.total, 0)
      if (total)
        await tx
          .updateTable('settlements')
          .set({ paid: total, tendered: total })
          .where('id', '=', id)
          .execute()
      else await tx.deleteFrom('settlements').where('id', '=', id).execute()
    }
    const rules = (plan.rules ?? []).filter((r) => {
      if (!r.portionIds.some((id) => restored.has(id))) return true
      for (const id of r.portionIds) restored.add(id)
      return false
    })
    rules.push(...fixedRules(bills, [...restored]))
    await writePlan(tx, commandId, {
      id: plan.id,
      version: plan.version + 1,
      orderIds: plan.orderIds,
      confirmed: plan.confirmed,
      unassigned: plan.unassigned,
      bills,
      ...(rules.length ? { rules } : {}),
    })
  }
  if (plan) await rotate(tx, plan.id)
  await advance(tx, plan ? (plan.orderIds as OrderId[]) : ids)
}
