import type { Command } from '@dinehalo/contracts'
import type { BusinessDayId, DiningSessionId, OrderId, Version } from '@dinehalo/domain-primitives'
import { newId, type Tx } from '../../platform/schema.ts'
import { requireRule } from '../../platform/errors.ts'
import { queueTasks } from '../kitchen/index.ts'
import { issue, cash } from '../billing/index.ts'
import { finish } from '../dining/index.ts'
import { transition } from './domain/order.ts'
import { add } from './add.ts'

export async function createOrder(tx: Tx, sessionId: DiningSessionId, at: string) {
  const id = newId<OrderId>()
  await tx
    .insertInto('orders')
    .values({ id, session_id: sessionId, status: 'draft', version: 1 as Version, created: at })
    .execute()
  return { entityId: id, version: 1 }
}

export async function updateOrder(
  tx: Tx,
  c: Extract<Command, { orderId: string }>,
  dayId: BusinessDayId,
  at: string,
) {
  const order = await tx
    .selectFrom('orders as o')
    .innerJoin('sessions as s', 'o.session_id', 's.id')
    .selectAll('o')
    .where('o.id', '=', c.orderId as OrderId)
    .where('s.day_id', '=', dayId)
    .executeTakeFirst()
  requireRule(order, 'NOT_FOUND')
  requireRule(order.version === c.version, 'VERSION_CONFLICT')
  const next = transition(c.kind, order)
  requireRule(next, 'INVALID_STATE')
  const updated = await tx
    .updateTable('orders')
    .set(next)
    .where('id', '=', order.id)
    .where('version', '=', order.version)
    .returning('id')
    .executeTakeFirst()
  requireRule(updated, 'VERSION_CONFLICT')
  const receipt = { entityId: order.id, version: next.version }
  switch (c.kind) {
    case 'cancelEmpty': {
      const item = await tx
        .selectFrom('items')
        .select('id')
        .where('order_id', '=', order.id)
        .executeTakeFirst()
      requireRule(!item, 'INVALID_STATE')
      await finish(tx, order.session_id, at)
      break
    }
    case 'add':
      return { ...receipt, portionId: await add(tx, order.id, c) }
    case 'send': {
      const lines = await tx
        .selectFrom('items as i')
        .innerJoin('portions as p', 'p.item_id', 'i.id')
        .select(['p.id', 'p.total'])
        .where('i.order_id', '=', order.id)
        .execute()
      requireRule(lines.length, 'EMPTY')
      await queueTasks(
        tx,
        order.id,
        lines.map((p) => p.id),
        c.commandId,
        at,
      )
      const checkId = await issue(
        tx,
        order.id,
        lines.reduce((n, p) => n + p.total, 0),
      )
      return { ...receipt, checkId }
    }
    case 'cash': {
      const payment = await cash(tx, order.id, c.checkId, c.tendered, at)
      await finish(tx, order.session_id, at)
      return { ...receipt, ...payment }
    }
  }
  return receipt
}
