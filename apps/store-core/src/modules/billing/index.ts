export type { ChannelAttempt, ChannelResult } from './m7-channel.ts'
export { recoverQueued, processChannel, paymentCommand } from './m7-payments.ts'
export { recordCash, readOps, paymentState, totals, openOp, effectiveTip } from './m7-store.ts'
export { guardPaymentEdit, hasPaymentLock } from './m7-bills.ts'
import { cents, type CheckId, type OrderId } from '@dinehalo/domain-primitives'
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
export { verifyWholeCheck, recordWhole as cash } from './whole.ts'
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
