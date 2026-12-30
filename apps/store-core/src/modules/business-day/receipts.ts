import { sql } from 'kysely'
import type { BusinessDayId } from '@dinehalo/domain-primitives'
import type { Tx } from '../../platform/schema.ts'
import { requireRule } from '../../platform/errors.ts'

// A successful cash command is authoritative even if the terminal lost its response.
// Project acknowledgements from committed events so restart and rollback need no separate queue.
function tracked(tx: Tx, id: BusinessDayId) {
  return tx
    .selectFrom('audit as a')
    .where('a.day_id', '=', id)
    .where('a.outcome', '=', 'success')
    .where('a.kind', 'in', ['cash', 'payBills', 'takePayment'])
    .where(sql<boolean>`json_extract(a.detail,'$.requireReceipt') = 1`)
}
export async function pendingReceipts(tx: Tx, id: BusinessDayId, sessions?: string[]) {
  let query = tracked(tx, id).where((eb) =>
    eb.not(
      eb.exists(
        eb
          .selectFrom('audit as ack')
          .select('ack.seq')
          .where('ack.day_id', '=', id)
          .where('ack.kind', '=', 'confirmCash')
          .where('ack.outcome', '=', 'success')
          .where('ack.entity_id', '=', sql<string>`json_extract(a.detail,'$.paymentId')`),
      ),
    ),
  )
  if (sessions) {
    query = query.where(sql<boolean>`EXISTS (
 SELECT 1 FROM orders o WHERE o.session_id IN (${sql.join(sessions)}) AND
 (o.id=a.entity_id OR EXISTS(SELECT 1 FROM json_each(a.detail,'$.orderIds') j WHERE j.value=o.id) OR EXISTS (SELECT 1 FROM paid_lines l JOIN paid_bills b ON l.bill_id=b.bill_id WHERE l.order_id=o.id AND b.settlement_id=json_extract(a.detail,'$.paymentId'))))`)
  }
  return query
    .select([
      'a.command_id as commandId',
      'a.terminal',
      sql<string>`json_extract(a.detail,'$.paymentId')`.as('paymentId'),
      sql<number>`json_extract(a.detail,'$.paid')`.as('paid'),
    ])
    .orderBy('a.seq')
    .execute()
}
export async function confirmCash(tx: Tx, id: BusinessDayId, payment: string) {
  const receipt = await tracked(tx, id)
    .where(sql<boolean>`json_extract(a.detail,'$.paymentId') = ${payment}`)
    .select('a.command_id')
    .executeTakeFirst()
  requireRule(receipt, 'NOT_FOUND')
  return {
    entityId: payment,
    orderTransition: 'cash receipt verified',
    diningChange: { originalCommandId: receipt.command_id },
  }
}
