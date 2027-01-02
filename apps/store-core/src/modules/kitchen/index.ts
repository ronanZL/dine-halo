import type { OrderId, PortionId, TaskId, TableId } from '@dinehalo/domain-primitives'
import { newId, type Tx, type Schema } from '../../platform/schema.ts'
export { listLegacy, reviewLegacy } from './legacy.ts'
export { syncKitchen } from './batch.ts'
export { readConfig, previewConfig, publishConfig } from './config.ts'
export { kitchenAction } from './actions.ts'
export type { TicketBody } from './jobs.ts'
export { claimJob, finishJob, recoverSending } from './spool.ts'
export { sendTicket } from './device.ts'
export { workBoard } from './board.ts'
export { printBoard } from './print-admin.ts'
export { receiptJobs, paymentSlip } from './receipts.ts'
export { packBoard, packOrder, guardPickup } from './packing.ts'
export { progressBoard } from './progress.ts'
export { carryPreview, confirmCarry } from './carry.ts'

export async function createBatch(tx: Tx, orderId: OrderId, commandId: string, at: string) {
  const last = await tx
    .selectFrom('kitchen_batches')
    .select('batch_no')
    .where('order_id', '=', orderId)
    .orderBy('batch_no', 'desc')
    .limit(1)
    .executeTakeFirst()
  const batchNo = (last?.batch_no ?? 0) + 1
  await tx
    .insertInto('kitchen_batches')
    .values({ order_id: orderId, command_id: commandId, batch_no: batchNo, created: at })
    .execute()
  return batchNo
}

export async function queueTasks(
  tx: Tx,
  orderId: OrderId,
  portions: { id: PortionId; snapshot: string; seat_no: number | null }[],
  commandId: string,
  at: string,
  tableId: TableId | null,
) {
  for (const p of portions) {
    const id = newId<TaskId>()
    await tx
      .insertInto('tasks')
      .values({
        id,
        order_id: orderId,
        portion_id: p.id,
        command_id: commandId,
        snapshot: p.snapshot,
        seat_no: p.seat_no,
        created: at,
        status: 'pending',
      })
      .execute()
    if (tableId) await tx.insertInto('task_service').values({ task_id: id, table_id: tableId }).execute()
  }
}

export async function issueTicket(
  tx: Tx,
  portionId: PortionId,
  tableId: TableId | null,
  ticket: Omit<Schema['kitchen_tickets'], 'task_id'>,
) {
  const task = await tx
    .selectFrom('tasks')
    .select('id')
    .where('portion_id', '=', portionId)
    .executeTakeFirstOrThrow()
  await tx
    .insertInto('kitchen_tickets')
    .values({ ...ticket, task_id: task.id })
    .execute()
  if (tableId)
    await tx
      .insertInto('ticket_service')
      .values({ command_id: ticket.command_id, table_id: tableId })
      .execute()
  return task.id
}
