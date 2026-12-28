import { sql } from 'kysely'
import type { OrderView, State, ApprovalMode } from '@dinehalo/contracts'
import type { PriceSnapshot } from '@dinehalo/pricing'
import type { Tx } from './platform/schema.ts'

// A single consistent read model for the small demonstration dataset.
export async function snapshot(db: Tx, approvalMode: ApprovalMode): Promise<State> {
  const store = await db
    .selectFrom('stores')
    .select(['id', 'zh', 'en', 'zone', 'tax_bps as taxBps'])
    .executeTakeFirstOrThrow()
  const days = await db
    .selectFrom('days')
    .selectAll()
    .orderBy(sql`rowid`, 'desc')
    .execute()
  const portions = await db
    .selectFrom('portions as p')
    .innerJoin('items as i', 'i.id', 'p.item_id')
    .leftJoin('stock_debits as d', 'd.portion_id', 'p.id')
    .select([
      'p.id',
      'd.pool_id',
      'p.item_id as itemId',
      'p.snapshot',
      'p.original_offer',
      'p.status',
      'p.held_at',
      'p.seat_no',
      'i.order_id as orderId',
    ])
    .orderBy(sql`p.rowid`)
    .execute()
  const checks = await db.selectFrom('checks').selectAll().execute()
  const payments = await db.selectFrom('payments').selectAll().execute()
  const rows = await db
    .selectFrom('orders as o')
    .innerJoin('sessions as s', 's.id', 'o.session_id')
    .innerJoin('assignments as a', 'a.session_id', 's.id')
    .select([
      'o.id',
      'o.status',
      'o.version',
      'o.created',
      's.day_id as dayId',
      's.id as sessionId',
      'a.table_id as tableId',
    ])
    .orderBy(sql`o.rowid`, 'desc')
    .execute()
  const byOrder = Map.groupBy(portions, (p) => p.orderId)
  const byCheck = new Map(payments.map((p) => [p.check_id, p]))
  const bills = new Map(checks.map((c) => [c.order_id, c]))
  const orders = rows.map((o): OrderView => {
    const lines = (byOrder.get(o.id) ?? []).map((p) => ({
      ...(JSON.parse(p.snapshot) as PriceSnapshot),
      id: p.id,
      itemId: p.itemId,
      seatNo: p.seat_no,
      status: p.status,
      heldAt: p.held_at,
      canRestock: o.status === 'sent' && p.status === 'sent' && p.pool_id !== null,
      offer:
        (p.status === 'unsent' || (p.status === 'sent' && o.status === 'sent')) && p.original_offer
          ? JSON.parse(p.original_offer)
          : null,
    }))
    const check = bills.get(o.id)
    const payment = check && byCheck.get(check.id)
    return {
      ...o,
      portions: lines,
      unsentCount: lines.filter((p) => p.status === 'unsent').length,
      total: lines.reduce((total, p) => (p.status === 'cancelled' ? total : total + p.total), 0),
      check: check ? { id: check.id, due: check.due, status: check.status } : null,
      payment: payment
        ? {
            id: payment.id,
            method: payment.method,
            tendered: payment.tendered,
            paid: payment.paid,
            change: payment.change,
            at: payment.at,
          }
        : null,
    }
  })
  return {
    store: { ...store, approvalMode, country: 'US', currency: 'USD' },
    tables: await db.selectFrom('tables').selectAll().orderBy('id').execute(),
    stock: await db
      .selectFrom('stock_links as l')
      .innerJoin('stock_pools as p', 'p.id', 'l.pool_id')
      .select(['l.code', 'p.id as poolId', 'p.remaining'])
      .orderBy('l.code')
      .execute(),
    menu: (
      await db
        .selectFrom('menu')
        .select('offer')
        .orderBy(sql`rowid`)
        .execute()
    ).map((row) => JSON.parse(row.offer)),
    days: days.map((d) => ({ ...d, report: d.report ? JSON.parse(d.report) : null })),
    orders,
    tasks: (
      await db
        .selectFrom('tasks as t')
        .innerJoin('kitchen_batches as b', 'b.command_id', 't.command_id')
        .select([
          't.id',
          't.order_id as orderId',
          't.portion_id as portionId',
          't.command_id as commandId',
          't.created',
          't.status',
          't.snapshot',
          't.seat_no as seatNo',
          'b.batch_no as batchNo',
        ])
        .orderBy(sql`t.rowid`)
        .execute()
    ).map((t) => ({ ...t, snapshot: JSON.parse(t.snapshot) as PriceSnapshot })),
    tickets: (
      await db
        .selectFrom('kitchen_tickets as k')
        .leftJoin('stock_returns as r', 'r.command_id', 'k.command_id')
        .select([
          'k.command_id as commandId',
          'k.task_id as taskId',
          'k.created',
          'k.kind',
          'k.reason',
          'k.approved_by as approvedBy',
          'k.seat_no as seatNo',
          'k.original',
          'k.replacement',
          'r.quantity',
          'r.reason as stockReason',
          'r.approved_by as stockApprover',
        ])
        .orderBy(sql`k.rowid`)
        .execute()
    ).map(({ original, replacement, quantity, stockReason, stockApprover, ...ticket }) => ({
      ...ticket,
      before: JSON.parse(original) as PriceSnapshot,
      after: replacement ? (JSON.parse(replacement) as PriceSnapshot) : null,
      restock: quantity ? { quantity, reason: stockReason!, approvedBy: stockApprover! } : null,
    })),
    audit: await db
      .selectFrom('audit')
      .select([
        'seq',
        'at',
        'day_id as dayId',
        'entity_id as entityId',
        'actor',
        'terminal',
        'kind',
        'command_id as commandId',
        'request_id as requestId',
        'outcome',
        'detail',
      ])
      .orderBy('seq', 'desc')
      .execute(),
  }
}
