import { cents, type CheckId, type OrderId, type PaymentId } from '@dinehalo/domain-primitives'
import { newId, type Tx } from '../../platform/schema.ts'
import { requireRule } from '../../platform/errors.ts'
export async function issue(tx: Tx, orderId: OrderId, amount: number) {
  const id = newId<CheckId>()
  await tx
    .insertInto('checks')
    .values({ id, order_id: orderId, due: cents(amount), status: 'open' })
    .execute()
  return id
}
export async function cash(tx: Tx, orderId: OrderId, checkId: string, tendered: number, at: string) {
  const check = await tx
    .selectFrom('checks')
    .selectAll()
    .where('order_id', '=', orderId)
    .where('id', '=', checkId as CheckId)
    .executeTakeFirst()
  requireRule(check && check.status === 'open', 'INVALID_STATE')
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
