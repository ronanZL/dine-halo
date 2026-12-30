import type { Offer, PriceSnapshot } from '@dinehalo/pricing'
import { sql } from 'kysely'
import { canApprove } from '../staff/index.ts'
import { type Command, type ApprovalMode } from '@dinehalo/contracts'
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
import { addBatch, cash, cancelCheck, verifyWholeCheck, checkSplit } from '../billing/index.ts'
import { locations, afterOrder, checkAssistance } from '../dining/index.ts'
import { transition } from './domain/order.ts'
import { changePortion, findPortion } from './portion.ts'
export type { PortionChange } from './portion.ts'
import { beforeChange, checkBatch } from './rules.ts'
import { authorize, catalog, current } from '../menu/index.ts'
import { add } from './add.ts'

export async function createOrder(tx: Tx, sessionId: DiningSessionId, at: string) {
  const id = newId<OrderId>()
  await tx
    .insertInto('orders')
    .values({ id, session_id: sessionId, status: 'draft', version: 1 as Version, created: at })
    .execute()
  return { entityId: id, version: 1 }
}

export async function createQuick(
  tx: Tx,
  session: { id: DiningSessionId; pickup: number },
  c: Extract<Command, { kind: 'quick' }>,
  at: string,
) {
  const order = await createOrder(tx, session.id, at)
  const portionId = await add(
    tx,
    order.entityId,
    { ...c, kind: 'add', orderId: order.entityId, version: 1 },
    at,
  )
  return { ...order, pickup: session.pickup, portionId, orderTransition: 'new -> ' + c.mode }
}

export async function updateOrder(
  tx: Tx,
  c: Exclude<Extract<Command, { orderId: string }>, { kind: 'pickup' | 'addOn' }>,
  dayId: BusinessDayId,
  at: string,
  mode: ApprovalMode,
) {
  const order = await tx
    .selectFrom('orders as o')
    .innerJoin('sessions as s', 'o.session_id', 's.id')
    .leftJoin('quick_sessions as q', 'q.session_id', 's.id')
    .leftJoin('dining_sessions as d', 'd.session_id', 's.id')
    .leftJoin(locations(tx), 'a.session_id', 's.id')
    .select(['q.mode', 'q.pickup', 'd.server', 'a.table_id', 'a.group_id', 'a.source'])
    .selectAll('o')
    .where('o.id', '=', c.orderId as OrderId)
    .where('s.day_id', '=', dayId)
    .executeTakeFirst()
  requireRule(order, 'NOT_FOUND')
  requireRule(order.version === c.version, 'VERSION_CONFLICT')
  if (c.kind === 'discount') requireRule(order.status !== 'draft', 'UNSENT')
  const next = transition(c.kind, order)
  requireRule(next, 'INVALID_STATE')
  if (!order.mode) {
    requireRule(order.table_id, 'INVALID_STATE')
    await checkAssistance(tx, c, order.server)
  }
  if (order.status === 'sent') await verifyWholeCheck(tx, order.id)
  if (c.kind === 'cash' || c.kind === 'cancelSent') {
    const payment = await tx
      .selectFrom('paid_lines')
      .select('bill_id')
      .where('order_id', '=', order.id)
      .executeTakeFirst()
    requireRule(!payment, 'PAID_LOCK')
    await checkSplit(tx, order.id, c.kind === 'cash')
  }
  if ('seatNo' in c && c.seatNo != null) {
    const table = await tx
      .selectFrom(locations(tx))
      .innerJoin('tables as t', 'a.table_id', 't.id')
      .select('t.seats')
      .where('a.session_id', '=', order.session_id)
      .executeTakeFirst()
    // Moving to a smaller table must not force a seat change on an existing dish.
    if (!table || c.seatNo > table.seats) {
      requireRule(
        table &&
          c.kind === 'editPortion' &&
          (await findPortion(tx, order.id, c.portionId)).seat_no === c.seatNo,
        'INVALID_SEAT',
      )
    }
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
    orderTransition: order.status + ' -> ' + next.status,
  }
  const complete = async () => {
    const { transition, diningChange } = await afterOrder(
      tx,
      order.session_id,
      at,
      next.status === 'paid',
    )
    return {
      ...receipt,
      orderTransition: receipt.orderTransition + transition,
      ...(diningChange ? { diningChange } : {}),
    }
  }
  await beforeChange(tx, order.id, c)
  if (c.kind === 'cash' || c.kind === 'cancelSent')
    requireRule(
      !(await tx
        .selectFrom('swaps')
        .select('original')
        .where('order_id', '=', order.id)
        .where('replacement', 'is', null)
        .executeTakeFirst()),
      'WHOLE_SET',
    )
  switch (c.kind) {
    case 'changeMode': {
      requireRule(
        order.mode &&
          (order.mode !== c.mode ||
            c.reservation ||
            (
              await tx
                .selectFrom('pickups')
                .select('name')
                .where('order_id', '=', order.id)
                .executeTakeFirst()
            )?.name),
        'INVALID_STATE',
      )
      // Both modes use the same on-site price and tax. Do not replace saved offers.
      const offers = await current(tx, at, await catalog(tx))
      const rows = await tx
        .selectFrom('portions as p')
        .innerJoin('items as i', 'i.id', 'p.item_id')
        .select(['i.code', 'p.original_offer', 'p.snapshot'])
        .where('i.order_id', '=', order.id)
        .where('p.status', '=', 'unsent')
        .execute()
      for (const row of rows) {
        const offer = offers.find((o) => o.code === row.code)
        const prior: Offer | null = JSON.parse(row.original_offer ?? 'null')
        const saved: PriceSnapshot = JSON.parse(row.snapshot)
        // A settings revision alone does not change a saved quote.
        const saleBasis = (o: Offer) => o.basis?.replace(/@\d+$/, '').replace(/^settings-\d+$/, '') ?? ''
        requireRule(
          offer &&
            prior &&
            prior.revision === offer.revision &&
            saleBasis(prior) === saleBasis(offer) &&
            (offer.tax ?? saved.taxBps) === saved.taxBps,
          'MENU_CHANGED',
        )
        requireRule(
          !offer.blocked &&
            saved.choices.every((v) =>
              offer.groups.some(
                (g) => g.id === v.group && g.options.some((a) => a.id === v.id && !a.blocked),
              ),
            ),
          'PAUSED',
        )
      }
      await tx
        .updateTable('quick_sessions')
        .set({ mode: c.mode })
        .where('session_id', '=', order.session_id)
        .executeTakeFirstOrThrow()
      return { ...receipt, orderTransition: order.mode + ' -> ' + c.mode }
    }
    case 'discount':
      break
    case 'endSwap': {
      await authorize(tx, c)
      const r = await tx
        .updateTable('swaps')
        .set({ replacement: 'closed-' + c.portionId })
        .where('original', '=', c.portionId as PortionId)
        .where('order_id', '=', order.id)
        .where('replacement', 'is', null)
        .executeTakeFirst()
      requireRule(r.numUpdatedRows === 1n, 'WHOLE_SET')
      break
    }
    case 'cancelEmpty': {
      const item = await tx
        .selectFrom('items')
        .select('id')
        .where('order_id', '=', order.id)
        .executeTakeFirst()
      requireRule(!item, 'INVALID_STATE')
      return complete()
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
        requireRule(c.approvedBy && (await canApprove(tx, c.actor, c.approvedBy)), 'APPROVAL_REQUIRED')
        const checkId = await cancelCheck(tx, order.id)
        return { ...(await complete()), checkId }
      }
      return complete()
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
      return { ...receipt, ...(await changePortion(tx, order.id, c, at, mode, order.table_id)) }
    case 'resolveShared': {
      const p = await findPortion(tx, order.id, c.portionId)
      requireRule(order.group_id && p.status !== 'cancelled', 'INVALID_STATE')
      const resolved = await tx
        .updateTable('shared_portions')
        .set({ resolved: at })
        .where('portion_id', '=', p.id)
        .where('group_id', '=', order.group_id)
        .where('resolved', 'is', null)
        .returning('portion_id')
        .executeTakeFirst()
      requireRule(resolved, 'INVALID_STATE')
      return {
        ...receipt,
        portionId: p.id,
        orderTransition: 'shared -> assigned',
        diningChange: { groupId: order.group_id, sessionId: order.session_id, tableId: order.source },
      }
    }
    case 'add': {
      const portionId = await add(tx, order.id, c, at)
      if (c.shared) {
        requireRule(order.group_id && c.seatNo == null, 'INVALID')
        await tx
          .insertInto('shared_portions')
          .values({ portion_id: portionId, group_id: order.group_id, resolved: null })
          .execute()
      }
      if (order.table_id)
        await tx
          .insertInto('portion_service')
          .values({
            portion_id: portionId,
            table_id: order.table_id,
            entered_by: c.actor ?? 'Demo Lin',
            credited_to: order.server,
          })
          .execute()
      return { ...receipt, portionId }
    }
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
        .select([
          'p.id',
          'p.total',
          'p.status',
          'p.snapshot',
          'p.original_offer',
          'p.seat_no',
          'p.held_at',
          'i.code',
        ])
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
      await checkBatch(tx, c, lines, at)
      const batchNo = await createBatch(tx, order.id, c.commandId, at)
      await debit(tx, c.commandId, lines)
      await queueTasks(tx, order.id, lines, c.commandId, at, order.table_id)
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
      const pending = await tx
        .selectFrom('shared_portions as sp')
        .innerJoin('portions as p', 'p.id', 'sp.portion_id')
        .innerJoin('items as i', 'i.id', 'p.item_id')
        .select('p.id')
        .where('i.order_id', '=', order.id)
        .where('sp.resolved', 'is', null)
        .where('p.status', '!=', 'cancelled')
        .executeTakeFirst()
      requireRule(!pending, 'GROUP_BLOCKED')
      const payment = await cash(tx, order.id, c, at, order.table_id)
      return { ...(await complete()), ...payment }
    }
  }
  return receipt
}
