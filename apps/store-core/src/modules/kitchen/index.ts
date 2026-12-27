import type { OrderId, PortionId, TaskId } from '@dinehalo/domain-primitives'
import { newId, type Tx } from '../../platform/schema.ts'
export async function queueTasks(
  tx: Tx,
  orderId: OrderId,
  portions: PortionId[],
  commandId: string,
  at: string,
) {
  for (const portionId of portions) {
    await tx
      .insertInto('tasks')
      .values({
        id: newId<TaskId>(),
        order_id: orderId,
        portion_id: portionId,
        command_id: commandId,
        created: at,
        status: 'pending',
      })
      .execute()
  }
}
