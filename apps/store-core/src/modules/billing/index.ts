import {
  cents,
  type CheckId,
  type OrderId,
  type PaymentId,
  type TableId,
} from '@dinehalo/domain-primitives'
import type { Command } from '@dinehalo/contracts'
import { singleCheck, syncShares } from './whole.ts'
import { newId, type Tx } from '../../platform/schema.ts'
import { requireRule } from '../../platform/errors.ts'

export {
  settlementState,
  settle,
  notePaid,
  changeLimit,
  finishPaid,
  reviewChange,
} from './settlements.ts'
export { paidByPortion, residual, invalidateOrder, rotate as rotateQuote } from './balances.ts'
export { verifyWholeCheck } from './whole.ts'
export { checkSplit, editSplit, setSplitMode, splitState, syncSplit } from './splits.ts'
export async function addBatch(tx: Tx, orderId: OrderId, amount: number, first: boolean) {
  if (!first) return (await adjustCheck(tx, orderId, 0, amount)).id
  const existing = await tx
    .selectFrom('checks')
    .select('id')
    .where('order_id', '=', orderId)
    .executeTakeFirst()
  requireRule(!existing, 'INVALID_STATE')
  const id = newId<CheckId>()
  await tx
    .insertInto('checks')
    .values({ id, order_id: orderId, due: cents(amount), status: 'open' })
    .execute()
  await syncShares(tx, orderId, id, amount)
  return id
}
export async function adjustCheck(tx: Tx, orderId: OrderId, previous: number, replacement: number) {
  const check = await singleCheck(tx, orderId)
  requireRule(check.due >= previous, 'INVALID_STATE')
  const due = cents(check.due - previous + replacement)
  await tx
    .updateTable('checks')
    .set({ due, version: check.version + 1 })
    .where('id', '=', check.id)
    .execute()
  await syncShares(tx, orderId, check.id, due)
  return { id: check.id, due }
}
export async function cancelCheck(tx: Tx, orderId: OrderId) {
  const check = await singleCheck(tx, orderId)
  requireRule(check.due === 0, 'INVALID_STATE')
  await tx
    .updateTable('checks')
    .set({ status: 'cancelled', version: check.version + 1 })
    .where('id', '=', check.id)
    .execute()
  return check.id
}
export async function cash(
  tx: Tx,
  orderId: OrderId,
  command: Extract<Command, { kind: 'cash' }>,
  at: string,
  tableId: TableId | null,
) {
  const { checkId, tendered, expectedCheck } = command
  const check = await singleCheck(tx, orderId)
  requireRule(check.id === checkId, 'INVALID_STATE')
  requireRule(check.due > 0, 'INVALID_STATE')
  if (expectedCheck)
    requireRule(
      check.version === expectedCheck.version && check.due === expectedCheck.due,
      'VERSION_CONFLICT',
    )
  const lines = await tx
    .selectFrom('items as i')
    .innerJoin('portions as p', 'p.item_id', 'i.id')
    .select(['p.status', 'p.total'])
    .where('i.order_id', '=', orderId)
    .execute()
  requireRule(!lines.some((l) => l.status === 'unsent'), 'UNSENT')
  requireRule(
    lines.some((l) => l.status === 'sent'),
    'INVALID_STATE',
  )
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
    .insertInto('payment_service')
    .values({ payment_id: paymentId, table_id: tableId, collected_by: command.actor ?? 'Demo Lin' })
    .execute()
  await tx
    .insertInto('payment_allocations')
    .values({ payment_id: paymentId, check_id: check.id, amount: check.due })
    .execute()
  await tx
    .updateTable('checks')
    .set({ status: 'paid', version: check.version + 1 })
    .where('id', '=', check.id)
    .execute()
  return {
    change,
    paymentId,
    checkId: check.id,
    settlements: [{ checkId: check.id, amount: check.due }],
  }
}
