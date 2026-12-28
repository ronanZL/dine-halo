import { sql } from 'kysely'
import { demoManager, type Command, type ApprovalMode } from '@dinehalo/contracts'
import type {
  BusinessDayId,
  DiningSessionId,
  OrderId,
  PortionId,
  Version,
} from '@dinehalo/domain-primitives'
import { newId, type Tx } from '../../platform/schema.ts'
import { requireRule } from '../../platform/errors.ts'
import { debit } from '../inventory/index.ts'
import { createBatch, queueTasks } from '../kitchen/index.ts'
import { addBatch, cash, cancelCheck } from '../billing/index.ts'
import { finish } from '../dining/index.ts'
import { transition } from './domain/order.ts'
import { changePortion, findPortion } from './portion.ts'
export type { PortionChange } from './portion.ts'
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
  mode: ApprovalMode,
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
  if ('seatNo' in c && c.seatNo != null) {
    const table = await tx
      .selectFrom('assignments as a')
      .innerJoin('tables as t', 'a.table_id', 't.id')
      .select('t.seats')
      .where('a.session_id', '=', order.session_id)
      .where('a.released', 'is', null)
      .executeTakeFirst()
    requireRule(table && c.seatNo <= table.seats, 'INVALID_SEAT')
  }
  const updated = await tx
    .updateTable('orders')
    .set(next)
    .where('id', '=', order.id)
    .where('version', '=', order.version)
    .returning('id')
    .executeTakeFirst()
  requireRule(updated, 'VERSION_CONFLICT')
  const receipt = {
    entityId: order.id,
    version: next.version,
    orderTransition:
      order.status +
      ' -> ' +
      next.status +
      (next.status === 'paid' || next.status === 'cancelled' ? ', occupied -> free' : ''),
  }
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
    case 'cancelSent':
    case 'cancelDraft': {
      const portions = await tx
        .selectFrom('items as i')
        .innerJoin('portions as p', 'i.id', 'p.item_id')
        .select('p.status')
        .where('i.order_id', '=', order.id)
        .execute()
      requireRule(portions.length && portions.every((p) => p.status === 'cancelled'), 'INVALID_STATE')
      if (c.kind === 'cancelSent') {
        requireRule(c.reason?.trim(), 'REASON_REQUIRED')
        requireRule(c.approvedBy === demoManager, 'APPROVAL_REQUIRED')
        const checkId = await cancelCheck(tx, order.id)
        await finish(tx, order.session_id, at)
        return { ...receipt, checkId }
      }
      await finish(tx, order.session_id, at)
      break
    }
    case 'holdPortion':
    case 'resumePortion': {
      const row = await findPortion(tx, order.id, c.portionId)
      const hold = c.kind === 'holdPortion'
      requireRule(row.status === 'unsent', 'INVALID_STATE')
      requireRule(hold ? row.held_at === null : row.held_at !== null, 'INVALID_STATE')
      await tx
        .updateTable('portions')
        .set({ held_at: hold ? at : null })
        .where('id', '=', row.id)
        .execute()
      return { ...receipt, portionId: row.id }
    }
    case 'editPortion':
    case 'cancelPortion':
      return { ...receipt, ...(await changePortion(tx, order.id, c, at, mode)) }
    case 'add':
      return { ...receipt, portionId: await add(tx, order.id, c) }
    case 'firePortion':
    case 'send': {
      // Legacy send requests without an explicit selection may only replay a saved receipt.
      const selection = c.kind === 'send' ? c.portionIds : [c.portionId]
      requireRule(selection, 'SELECTION_REQUIRED')
      requireRule(selection.length, 'EMPTY')
      requireRule(new Set(selection).size === selection.length, 'DUPLICATE_PORTION')
      const lines = await tx
        .selectFrom('items as i')
        .innerJoin('portions as p', 'p.item_id', 'i.id')
        .select(['p.id', 'p.total', 'p.status', 'p.snapshot', 'p.seat_no', 'p.held_at', 'i.code'])
        .where('i.order_id', '=', order.id)
        .where('p.id', 'in', selection as PortionId[])
        .orderBy(sql`p.rowid`)
        .execute()
      requireRule(lines.length === selection.length, 'NOT_FOUND')
      requireRule(
        lines.every((p) => p.status === 'unsent'),
        'INVALID_STATE',
      )
      if (c.kind === 'send')
        requireRule(
          lines.every((p) => p.held_at === null),
          'PORTION_HELD',
        )
      else
        requireRule(
          lines.every((p) => p.held_at !== null),
          'INVALID_STATE',
        )
      const batchNo = await createBatch(tx, order.id, c.commandId, at)
      await debit(tx, c.commandId, lines)
      await queueTasks(tx, order.id, lines, c.commandId, at)
      const portionIds = lines.map((p) => p.id)
      await tx
        .updateTable('portions')
        .set({ status: 'sent', held_at: null })
        .where('id', 'in', portionIds)
        .execute()
      const checkId = await addBatch(
        tx,
        order.id,
        lines.reduce((n, p) => n + p.total, 0),
        order.status === 'draft',
      )
      return { ...receipt, checkId, batchNo, portionIds }
    }
    case 'cash': {
      const payment = await cash(tx, order.id, c.checkId, c.tendered, at)
      await finish(tx, order.session_id, at)
      return { ...receipt, ...payment }
    }
  }
  return receipt
}
