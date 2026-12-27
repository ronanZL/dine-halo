import type { OrderId, PortionId, TaskId } from '@dinehalo/domain-primitives'
import { newId, type Tx, type Schema } from '../../platform/schema.ts'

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
) {
  for (const p of portions) {
    await tx
      .insertInto('tasks')
      .values({
        id: newId<TaskId>(),
        order_id: orderId,
        portion_id: p.id,
        command_id: commandId,
        snapshot: p.snapshot,
        seat_no: p.seat_no,
        created: at,
        status: 'pending',
      })
      .execute()
  }
}

export async function issueTicket(
  tx: Tx,
  portionId: PortionId,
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
  return task.id
}
