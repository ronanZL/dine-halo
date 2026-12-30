import type { TaskId } from '@dinehalo/domain-primitives'
import type { KitchenRequest, LegacyTask } from '@dinehalo/contracts'
import type { Tx } from '../../platform/schema.ts'

export function listLegacy(tx: Tx): Promise<LegacyTask[]> {
  return tx
    .selectFrom('kitchen_legacy as l')
    .innerJoin('tasks as t', 't.id', 'l.task_id')
    .innerJoin('portions as p', 'p.id', 't.portion_id')
    .innerJoin('items as i', 'i.id', 'p.item_id')
    .innerJoin('orders as o', 'o.id', 't.order_id')
    .leftJoin('quick_sessions as q', 'q.session_id', 'o.session_id')
    .leftJoin('task_service as s', 's.task_id', 't.id')
    .leftJoin('employees as e', 'e.id', 'l.reviewer')
    .select([
      't.id as taskId',
      't.order_id as orderId',
      't.portion_id as portionId',
      't.created',
      'p.status',
      'i.code',
      's.table_id as tableId',
      'q.pickup',
      'l.reviewed_at as reviewedAt',
      'e.name as reviewer',
      'l.reason',
    ])
    .orderBy('l.reviewed_at')
    .orderBy('t.created')
    .orderBy('t.id')
    .execute()
}

export async function reviewLegacy(
  tx: Tx,
  input: Extract<KitchenRequest, { action: 'review' }>,
  actor: string,
  device: string,
) {
  const { taskId, commandId, reason } = input
  // Separate namespace from the restricted alphabet of employee command IDs.
  const id = 'kitchen:' + commandId
  const fingerprint = JSON.stringify([actor, device, taskId, reason])
  const previous = await tx
    .selectFrom('identity_receipts')
    .selectAll()
    .where('id', '=', id)
    .executeTakeFirst()
  if (previous)
    return previous.fingerprint === fingerprint
      ? (JSON.parse(previous.result) as { ok: true; reviewedAt: number })
      : null
  const reviewedAt = Date.now()
  const result = await tx
    .updateTable('kitchen_legacy')
    .set({ reviewed_at: reviewedAt, reviewer: actor, reason })
    .where('task_id', '=', taskId as TaskId)
    .where('reviewed_at', 'is', null)
    .executeTakeFirst()
  if (result.numUpdatedRows !== 1n) return null
  const body = { ok: true, reviewedAt } as const
  await tx
    .insertInto('identity_audit')
    .values({
      actor,
      device,
      action: 'kitchen:review',
      target: taskId,
      success: 1,
      at: reviewedAt,
      detail: JSON.stringify({ commandId }),
    })
    .execute()
  await tx
    .insertInto('identity_receipts')
    .values({ id, fingerprint, result: JSON.stringify(body) })
    .execute()
  return body
}
