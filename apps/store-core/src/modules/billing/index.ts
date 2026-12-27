import { cents, type CheckId, type OrderId, type PaymentId } from '@dinehalo/domain-primitives'
import { newId, type Tx } from '../../platform/schema.ts'
import { requireRule } from '../../platform/errors.ts'
export async function addBatch(tx: Tx, orderId: OrderId, amount: number, first: boolean) {
  if (!first) {
    const check = await tx
      .updateTable('checks')
      .set((eb) => ({ due: eb('due', '+', cents(amount)) }))
      .where('order_id', '=', orderId)
      .where('status', '=', 'open')
      .returning('id')
      .executeTakeFirst()
    requireRule(check, 'INVALID_STATE')
    return check.id
  }
  const id = newId<CheckId>()
  await tx
    .insertInto('checks')
    .values({ id, order_id: orderId, due: cents(amount), status: 'open' })
    .execute()
  return id
}
export async function adjustCheck(tx: Tx, orderId: OrderId, previous: number, replacement: number) {
  const updated = await tx
    .updateTable('checks')
    .set((eb) => ({ due: eb(eb('due', '-', cents(previous)), '+', cents(replacement)) }))
    .where('order_id', '=', orderId)
    .where('status', '=', 'open')
    .where('due', '>=', previous)
    .returning(['id', 'due'])
    .executeTakeFirst()
  requireRule(updated, 'INVALID_STATE')
  return updated
}
export async function cancelCheck(tx: Tx, orderId: OrderId) {
  const check = await tx
    .updateTable('checks')
    .set({ status: 'cancelled' })
    .where('order_id', '=', orderId)
    .where('status', '=', 'open')
    .where('due', '=', 0)
    .returning('id')
    .executeTakeFirst()
  requireRule(check, 'INVALID_STATE')
  return check.id
}
export async function cash(tx: Tx, orderId: OrderId, checkId: string, tendered: number, at: string) {
  const check = await tx
    .selectFrom('checks')
    .selectAll()
    .where('order_id', '=', orderId)
    .where('id', '=', checkId as CheckId)
    .executeTakeFirst()
  requireRule(check && check.status === 'open', 'INVALID_STATE')
  const lines = await tx
    .selectFrom('items as i')
    .innerJoin('portions as p', 'p.item_id', 'i.id')
    .select(['p.status', 'p.total'])
    .where('i.order_id', '=', orderId)
    .execute()
  requireRule(!lines.some((l) => l.status === 'unsent'), 'UNSENT')
  const sent = lines.filter((l) => l.status === 'sent')
  requireRule(sent.length && sent.reduce((n, l) => n + l.total, 0) === check.due, 'INVALID_STATE')
  requireRule(cents(tendered) >= check.due, 'INSUFFICIENT')
  const change = cents(tendered - check.due)
  const paymentId = newId<PaymentId>()
  await tx
    .insertInto('payments')
    .values({
      id: paymentId,
      check_id: check.id,
      method: 'cash',
      paid: check.due,
      change,
      tendered,
      at,
    })
    .execute()
  await tx
    .updateTable('checks')
    .set({ status: 'paid' })
    .where('id', '=', check.id)
    .where('status', '=', 'open')
    .returning('id')
    .executeTakeFirstOrThrow()
  return { change, paymentId, checkId: check.id }
}
