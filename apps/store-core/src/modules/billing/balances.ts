import type { OrderId, PortionId } from '@dinehalo/domain-primitives'
import type { SplitPlan, M7Op } from '@dinehalo/contracts'
import { balances, readOps } from './m7-store.ts'
import { requireRule } from '../../platform/errors.ts'
import { newId, type Tx } from '../../platform/schema.ts'

type Money = { subtotal: number; discount: number; tax: number; total: number }
export function locked(ops: M7Op[], billId: string) {
  const { paid, pending } = balances(ops, billId)
  return paid > 0 || pending > 0
}
export function guardVoid(ops: M7Op[], ids: OrderId[]) {
  requireRule(
    !ops.some(
      (op) =>
        op.action === 'void' &&
        op.status !== 'succeeded' &&
        op.status !== 'notApplied' &&
        ids.some((id) => op.orderIds.includes(id)),
    ),
    'PAID_LOCK',
  )
}
export async function guardLegacyBills(tx: Tx, ids: OrderId[], billIds: string[]) {
  const ops = await readOps(tx)
  guardVoid(ops, ids)
  if (!billIds.length)
    requireRule(
      !ops.some(
        (op) =>
          op.action === 'charge' &&
          op.status !== 'succeeded' &&
          op.status !== 'notApplied' &&
          ids.some((id) => op.orderIds.includes(id)),
      ),
      'PAID_LOCK',
    )
  requireRule(!billIds.some((id) => locked(ops, id)), 'PAID_LOCK')
}
export async function paidByPortion(tx: Tx, ids?: OrderId[]) {
  let query = tx.selectFrom('paid_lines').selectAll()
  if (ids) query = query.where('order_id', 'in', ids)
  const result = new Map<PortionId, Money>()
  for (const row of await query.execute()) {
    const a = result.get(row.portion_id) ?? { subtotal: 0, discount: 0, tax: 0, total: 0 }
    for (const k of ['subtotal', 'discount', 'tax', 'total'] as const) a[k] += row[k]
    result.set(row.portion_id, a)
  }
  return result
}

export function residual<T extends Money & { portion_id: PortionId }>(
  line: T,
  locked: Map<PortionId, Money>,
): T[] {
  const paid = locked.get(line.portion_id)
  if (!paid) return [line]
  const rest = { ...line }
  for (const key of ['subtotal', 'discount', 'tax', 'total'] as const) {
    rest[key] = line[key] - paid[key]
    requireRule(Number.isSafeInteger(rest[key]) && rest[key] >= 0, 'PAID_LOCK')
  }
  requireRule(
    rest.subtotal >= rest.discount && rest.subtotal - rest.discount + rest.tax === rest.total,
    'PAID_LOCK',
  )
  return rest.total || rest.subtotal ? [rest] : []
}

export async function rotate(tx: Tx, id: string) {
  const token = newId<string>()
  await tx
    .insertInto('split_quotes')
    .values({ plan_id: id, token })
    .onConflict((oc) => oc.column('plan_id').doUpdateSet({ token }))
    .execute()
}
export async function invalidateOrder(tx: Tx, id: OrderId) {
  const link = await tx
    .selectFrom('split_orders')
    .select('plan_id')
    .where('order_id', '=', id)
    .executeTakeFirst()
  if (link?.plan_id) await rotate(tx, link.plan_id)
}
export async function quotePlan(tx: Tx, plan: SplitPlan) {
  const token = await tx
    .selectFrom('split_quotes')
    .select('token')
    .where('plan_id', '=', plan.id)
    .executeTakeFirst()
  const pending = await tx
    .selectFrom('portions as p')
    .innerJoin('items as i', 'i.id', 'p.item_id')
    .leftJoin('pending_bills as b', 'b.portion_id', 'p.id')
    .where('p.status', '=', 'unsent')
    .where('i.order_id', 'in', plan.orderIds as OrderId[])
    .select(['p.id', 'b.bill_id'])
    .orderBy('p.id')
    .orderBy('b.bill_id')
    .execute()
  const ids = new Set(plan.bills.map((b) => b.id))
  return {
    ...plan,
    quote: token?.token ?? plan.id + '-' + plan.version,
    pending: [...Map.groupBy(pending, (p) => p.id)].map(([portionId, rows]) => ({
      portionId,
      billIds: rows.every((r) => r.bill_id && ids.has(r.bill_id)) ? rows.map((r) => r.bill_id!) : [],
    })),
  }
}
