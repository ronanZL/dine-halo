import type { Command, Settlement, SplitBill, SplitPlan, SettledLine } from '@dinehalo/contracts'
import type { BusinessDayId, OrderId, PaymentId, PortionId, TableId } from '@dinehalo/domain-primitives'
import type { ShareRule } from '@dinehalo/pricing'
import { requireRule } from '../../platform/errors.ts'
import { newId, type Tx } from '../../platform/schema.ts'
import { afterOrder, locations } from '../dining/index.ts'
import { advance, portions, splitState, writePlan } from './splits.ts'
import { rotate, guardLegacyBills } from './balances.ts'
import { verifyWholeCheck } from './whole.ts'

type Action = Extract<Command, { kind: 'payBills' | 'assignPending' }>
export async function changeLimit(tx: Tx, c: Extract<Command, { kind: 'changeLimit' }>) {
  const row = await tx
    .updateTable('cash_settings')
    .set({ amount: c.amount, configured: 1 })
    .where('amount', '=', c.previous)
    .returning('id')
    .executeTakeFirst()
  requireRule(row, 'VERSION_CONFLICT')
  return { entityId: 'cash_settings', orderTransition: c.previous + ' -> ' + c.amount }
}

export async function reviewChange(tx: Tx, change: number, reviewed?: boolean, legacy = false) {
  const row = await tx.selectFrom('cash_settings').selectAll().executeTakeFirstOrThrow()
  requireRule(change < row.amount || reviewed || (legacy && !row.configured), 'CHANGE_REVIEW')
}

export async function notePaid(
  tx: Tx,
  day: BusinessDayId,
  c: Extract<Command, { kind: 'notePaid' }>,
  at: string,
) {
  const p = await tx
    .selectFrom('portions as p')
    .innerJoin('items as i', 'i.id', 'p.item_id')
    .innerJoin('orders as o', 'o.id', 'i.order_id')
    .innerJoin('sessions as s', 's.id', 'o.session_id')
    .where('s.day_id', '=', day)
    .where('p.id', '=', c.portionId as PortionId)
    .where('p.status', '=', 'sent')
    .select(['o.id', 'o.status', 'p.total'])
    .executeTakeFirst()
  requireRule(p && c.note.trim(), 'INVALID')
  const paid = await tx
    .selectFrom('paid_lines')
    .select('total')
    .where('portion_id', '=', c.portionId as PortionId)
    .execute()
  requireRule(
    p.status === 'paid' || (paid.length && paid.reduce((s, l) => s + l.total, 0) === p.total),
    'PAID_LOCK',
  )
  await tx
    .insertInto('paid_notes')
    .values({
      command_id: c.commandId,
      portion_id: c.portionId as PortionId,
      actor: c.actor ?? 'Demo Lin',
      note: c.note.trim(),
      at,
    })
    .execute()
  return { entityId: p.id, portionId: c.portionId as PortionId, orderTransition: 'paid note' }
}

export async function settlementState(tx: Tx) {
  const settings = await tx.selectFrom('cash_settings').selectAll().executeTakeFirstOrThrow()
  const payments = await tx.selectFrom('settlements').selectAll().orderBy('at', 'desc').execute()
  const bills = Map.groupBy(
    await tx.selectFrom('paid_bills').selectAll().execute(),
    (b) => b.settlement_id,
  )
  const settlements: Settlement[] = payments.map(
    ({ id, day_id, plan_id, actor, terminal, at, tendered, paid, change }) => ({
      id,
      dayId: day_id,
      planId: plan_id,
      actor,
      terminal,
      at,
      tendered,
      paid,
      change,
      bills: bills.get(id)!.map((b) => JSON.parse(b.detail)),
    }),
  )
  const paidNotes = await tx
    .selectFrom('paid_notes')
    .select(['portion_id as portionId', 'note', 'actor', 'at'])
    .orderBy('at')
    .execute()
  return {
    settlements,
    paidNotes,
    changeLimit: settings.amount,
    changeConfigured: !!settings.configured,
  }
}

export function fixedRules(bills: SplitBill[], portionIds: string[]) {
  const residual: ShareRule[] = []
  const free: string[] = []
  for (const id of portionIds) {
    const targets = bills.flatMap((b, bill) => {
      const p = b.pieces?.find((l) => l.portionId === id)
      return p && p.total > 0 ? [{ bill, value: p.total }] : []
    })
    if (targets.length) residual.push({ method: 'amounts', portionIds: [id], targets })
    else if (bills.some((b) => b.pieces?.some((p) => p.portionId === id))) free.push(id)
  }
  // A fully discounted dish still carries gross and discount. Keep it
  // within this scope on re-edit, never as a stand-alone zero cash rule.
  if (free.length) {
    const carrier = residual.sort((a, b) => b.targets.length - a.targets.length)[0]
    requireRule(carrier, 'INVALID_SPLIT')
    carrier.portionIds.push(...free)
  }
  return residual
}

// Remove the settled columns without rerounding a cent of another guest's bill.
// If a rule lost one of its payers, the surviving per-portion amounts become fixed.
function outstanding(plan: SplitPlan, bills: SplitBill[], orderIds: string[]): SplitPlan {
  const indexes = plan.bills.map((b) => bills.indexOf(b))
  const rules: ShareRule[] = []
  for (const r of plan.rules ?? []) {
    if (r.targets.every((t) => indexes[t.bill]! >= 0)) {
      rules.push({
        ...r,
        targets: r.targets.map((t) => ({ ...t, bill: indexes[t.bill]! })),
        extras: (r.extras ?? []).map((i) => indexes[i]!),
      })
      continue
    }
    rules.push(...fixedRules(bills, r.portionIds))
  }
  return {
    id: plan.id,
    version: plan.version + 1,
    orderIds,
    confirmed: true,
    unassigned: [],
    bills: bills.map((b, bill) => ({
      ...b,
      ...(b.pieces ? { pieces: b.pieces.map((p) => ({ ...p, bill })) } : {}),
    })),
    ...(rules.length ? { rules } : {}),
  }
}

export async function finishPaid(tx: Tx, id: OrderId, at: string) {
  const pending = await tx
    .selectFrom('items as i')
    .innerJoin('portions as p', 'p.item_id', 'i.id')
    .where('i.order_id', '=', id)
    .where('p.status', '=', 'unsent')
    .select('p.id')
    .executeTakeFirst()
  if (pending || (await portions(tx, [id])).length) return false
  const paid = await tx
    .selectFrom('paid_lines')
    .select('bill_id')
    .where('order_id', '=', id)
    .executeTakeFirst()
  if (!paid) return false
  const row = await tx
    .updateTable('orders')
    .set({ status: 'paid' })
    .where('id', '=', id)
    .where('status', '=', 'sent')
    .returning('session_id')
    .executeTakeFirstOrThrow()
  await tx
    .updateTable('checks')
    .set((eb) => ({ status: 'paid', version: eb('version', '+', 1) }))
    .where('order_id', '=', id)
    .where('status', '=', 'open')
    .executeTakeFirstOrThrow()
  await afterOrder(tx, row.session_id, at, true)
  return true
}

async function loadSelection(
  tx: Tx,
  day: BusinessDayId,
  c: Pick<Action, 'planId' | 'quote' | 'billIds'>,
) {
  const plan = (await splitState(tx)).splits.find((p) => p.id === c.planId)
  requireRule(plan && plan.quote === c.quote, 'VERSION_CONFLICT')
  const ids = plan.orderIds as OrderId[],
    selected = new Set(c.billIds)
  requireRule(c.billIds.length === selected.size, 'INVALID_SPLIT')
  const bills = plan.bills.filter((b) => selected.has(b.id))
  requireRule(bills.length === selected.size, 'VERSION_CONFLICT')
  const orders = await tx
    .selectFrom('orders as o')
    .innerJoin('sessions as s', 's.id', 'o.session_id')
    .innerJoin(locations(tx), 'a.session_id', 'o.session_id')
    .where('s.day_id', '=', day)
    .where('s.completed', 'is', null)
    .where('o.id', 'in', ids)
    .where('o.status', '=', 'sent')
    .select(['o.id', 'a.table_id', 'a.source'])
    .execute()
  requireRule(orders.length === ids.length, 'VERSION_CONFLICT')
  return { tx, plan, ids, selected, bills, orders }
}

export async function settle(tx: Tx, day: BusinessDayId, c: Action, at: string) {
  const selection = await loadSelection(tx, day, c)
  const { plan, ids, bills } = selection
  await guardLegacyBills(tx, ids, c.billIds)
  if (c.kind === 'assignPending') {
    const portionId = c.portionId as PortionId
    requireRule(
      plan.pending.some((p) => p.portionId === portionId),
      'VERSION_CONFLICT',
    )
    await tx.deleteFrom('pending_bills').where('portion_id', '=', portionId).execute()
    if (bills.length)
      await tx
        .insertInto('pending_bills')
        .values(bills.map((b) => ({ portion_id: portionId, bill_id: b.id })))
        .execute()
    await rotate(tx, plan.id)
    await advance(tx, ids)
    return {
      entityId: plan.id,
      portionId,
      orderTransition: 'pending assignment',
      diningChange: { billIds: c.billIds },
    }
  }
  return postBills(tx, day, c, at, await inspect(selection))
}

export async function inspectBills(
  tx: Tx,
  day: BusinessDayId,
  planId: string,
  quote: string,
  billIds: string[],
) {
  return inspect(await loadSelection(tx, day, { planId, quote, billIds }))
}

async function inspect(selection: Awaited<ReturnType<typeof loadSelection>>) {
  const { tx, plan, ids, selected, bills, orders } = selection
  requireRule(plan.confirmed && !plan.unassigned.length, 'SPLIT_INCOMPLETE')
  requireRule(
    plan.pending.every((p) => p.billIds.length && !p.billIds.some((id) => selected.has(id))),
    'UNSENT',
  )
  const unresolved = await tx
    .selectFrom('shared_portions as sp')
    .innerJoin('portions as p', 'p.id', 'sp.portion_id')
    .innerJoin('items as i', 'i.id', 'p.item_id')
    .where('i.order_id', 'in', ids)
    .where('sp.resolved', 'is', null)
    .where('p.status', '!=', 'cancelled')
    .select('p.id')
    .executeTakeFirst()
  requireRule(!unresolved, 'GROUP_BLOCKED')
  for (const id of ids) await verifyWholeCheck(tx, id)
  const lines = await portions(tx, ids)
  const byId = new Map<string, (typeof lines)[number]>(lines.map((l) => [l.portion_id, l]))
  const details = plan.bills.map((b) => {
    const allocated: SettledLine[] = []
    for (const p of [...b.portionIds, ...(b.pieces ?? [])]) {
      const row = byId.get(typeof p === 'string' ? p : p.portionId)
      requireRule(row, 'VERSION_CONFLICT')
      const { subtotal, discount, tax, total } = typeof p === 'string' ? row : p
      const o = orders.find((o) => o.id === row.order_id)!
      allocated.push({
        orderId: o.id,
        portionId: row.portion_id,
        tableId: o.table_id,
        origin: row.origin ?? o.source,
        subtotal,
        discount,
        tax,
        total,
      })
    }
    for (const key of ['subtotal', 'discount', 'tax', 'total'] as const)
      requireRule(allocated.reduce((n, l) => n + l[key], 0) === b[key], 'VERSION_CONFLICT')
    return { ...b, lines: allocated }
  })
  const portionsById = Map.groupBy(
    details.flatMap((b) => b.lines),
    (l) => l.portionId,
  )
  for (const row of lines)
    for (const key of ['subtotal', 'discount', 'tax', 'total'] as const)
      requireRule(
        portionsById.get(row.portion_id)?.reduce((n, p) => n + p[key], 0) === row[key],
        'VERSION_CONFLICT',
      )
  const paid = bills.reduce((s, b) => s + b.total, 0)
  requireRule(
    bills.every((b) => b.total > 0),
    'INVALID_SPLIT',
  )
  return { ...selection, details, paid }
}

export async function postBills(
  tx: Tx,
  day: BusinessDayId,
  c: Pick<
    Extract<Action, { kind: 'payBills' }>,
    'commandId' | 'terminal' | 'tendered' | 'reviewed' | 'quote' | 'billIds'
  > & { actor?: string },
  at: string,
  prepared: Awaited<ReturnType<typeof inspect>>,
) {
  const { plan, ids, selected, details, paid } = prepared
  requireRule(c.tendered >= paid, 'INSUFFICIENT')
  const change = c.tendered - paid
  await reviewChange(tx, change, c.reviewed)
  const paymentId = newId<PaymentId>()
  await tx
    .insertInto('settlements')
    .values({
      id: paymentId,
      day_id: day,
      plan_id: plan.id,
      command_id: c.commandId,
      at,
      actor: c.actor ?? 'Demo Lin',
      terminal: c.terminal,
      tendered: c.tendered,
      paid,
      change,
    })
    .execute()
  for (const bill of details.filter((b) => selected.has(b.id))) {
    await tx
      .insertInto('paid_bills')
      .values({ bill_id: bill.id, settlement_id: paymentId, detail: JSON.stringify(bill) })
      .execute()
    await tx
      .insertInto('paid_lines')
      .values(
        bill.lines.map((l) => ({
          bill_id: bill.id,
          order_id: l.orderId as OrderId,
          portion_id: l.portionId as PortionId,
          subtotal: l.subtotal,
          discount: l.discount,
          tax: l.tax,
          total: l.total,
          origin: l.origin,
          table_id: l.tableId as TableId,
        })),
      )
      .execute()
  }
  await advance(tx, ids)
  const active: OrderId[] = []
  for (const id of ids) if (!(await finishPaid(tx, id, at))) active.push(id)
  const remaining = plan.bills.filter((b) => !selected.has(b.id))
  if (remaining.length) {
    requireRule(active.length, 'INVALID_STATE')
    await writePlan(tx, c.commandId, outstanding(plan, remaining, active))
    await tx
      .insertInto('split_quotes')
      .values({ plan_id: plan.id, token: c.quote })
      .onConflict((oc) => oc.column('plan_id').doNothing())
      .execute()
  } else requireRule(!active.length, 'UNSENT')
  return {
    entityId: plan.id,
    paymentId,
    change,
    orderTransition: 'bills -> paid',
    diningChange: { billIds: c.billIds, paid, reviewed: !!c.reviewed },
  }
}
