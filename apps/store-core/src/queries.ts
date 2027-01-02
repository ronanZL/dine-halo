import { externalReceipts } from './modules/m10/index.ts'
import { serviceStaff } from './modules/staff/index.ts'
import { closingRevision, pendingReceipts } from './modules/business-day/index.ts'
import {
  paymentState,
  settlementState,
  paidByPortion,
  residual,
  splitState,
} from './modules/billing/index.ts'
import { locations, groupViews, readService } from './modules/dining/index.ts'
import { progressBoard } from './modules/kitchen/index.ts'
import { contactsEnabled } from './platform/contacts.ts'
import { settingsHistory } from './modules/settings/index.ts'
import { catalog, current } from './modules/menu/index.ts'
import { sql } from 'kysely'
import type { OrderView, State, ApprovalMode } from '@dinehalo/contracts'
import type { Offer, PriceSnapshot } from '@dinehalo/pricing'
import type { Tx } from './platform/schema.ts'

// A single consistent read model for the small demonstration dataset.
export async function snapshot(
  db: Tx,
  approvalMode: ApprovalMode,
  withEmployees = false,
): Promise<State> {
  const store = await db
    .selectFrom('stores')
    .select(['id', 'zh', 'en', 'zone', 'tax_bps as taxBps', 'cutoff'])
    .executeTakeFirstOrThrow()
  const days = await db
    .selectFrom('days')
    .innerJoin('day_context', 'days.id', 'day_context.day_id')
    .selectAll('days')
    .select(['day_context.zone', 'day_context.cutoff', 'day_context.estimated'])
    .orderBy(sql`days.rowid`, 'desc')
    .execute()
  const open = days.find((d) => !d.closed)
  const cat = await catalog(db)
  const menu = await current(db, new Date().toISOString(), cat)
  const debited = new Set(
    (await db.selectFrom('stock_debits').select('portion_id').execute()).map((d) => d.portion_id),
  )
  const portions = await db
    .selectFrom('portions as p')
    .innerJoin('items as i', 'i.id', 'p.item_id')
    .leftJoin('shared_portions as sp', (join) =>
      join.onRef('sp.portion_id', '=', 'p.id').on('sp.resolved', 'is', null),
    )
    .leftJoin('portion_service as ps', 'ps.portion_id', 'p.id')

    .select([
      'p.id',

      'sp.group_id as sharedGroup',
      'ps.table_id as originTableId',
      'ps.entered_by as enteredBy',
      'ps.credited_to as creditedTo',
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
  const payments = await db
    .selectFrom('payments as p')
    .leftJoin('payment_service as ps', 'ps.payment_id', 'p.id')
    .selectAll('p')
    .select(['ps.collected_by as collectedBy', 'ps.table_id as tableId'])
    .execute()
  const shares = Map.groupBy(
    await db.selectFrom('check_allocations').selectAll().orderBy('portion_id').execute(),
    (a) => a.check_id,
  )
  const settlements = Map.groupBy(
    await db.selectFrom('payment_allocations').selectAll().orderBy('check_id').execute(),
    (a) => a.payment_id,
  )
  const rows = await db
    .selectFrom('orders as o')
    .innerJoin('sessions as s', 's.id', 'o.session_id')
    .leftJoin('quick_sessions as q', 'q.session_id', 's.id')
    .leftJoin(locations(db), 'a.session_id', 's.id')
    .leftJoin('service_origins as origin', 'origin.session_id', 's.id')
    .leftJoin('dining_sessions as d', 'd.session_id', 's.id')
    .select((eb) => [
      'o.id',
      'origin.server as originalServer',
      'd.server',
      'o.status',
      'o.version',
      'o.created',
      's.day_id as dayId',
      's.id as sessionId',
      eb.fn
        .coalesce(
          'a.table_id',
          eb
            .selectFrom('assignments as past')
            .select('past.table_id')
            .whereRef('past.session_id', '=', 's.id')
            .orderBy('past.id', 'desc')
            .limit(1),
        )
        .as('tableId'),
      'q.mode',
      'q.pickup',
    ])
    .orderBy(sql`o.rowid`, 'desc')
    .execute()
  const byOrder = Map.groupBy(portions, (p) => p.orderId)
  const outside = await externalReceipts(db)
  const byCheck = new Map(payments.map((p) => [p.check_id, p]))
  const bills = Map.groupBy(checks, (c) => c.order_id)
  // Keep original prices, but never freeze a temporary selling restriction on an old portion.
  function editable(raw: string): Offer {
    const original: Offer = JSON.parse(raw)
    const active = menu.find((o) => o.code === original.code)
    if (!active?.basis) return original
    return {
      ...original,
      ...(original.lunchOnly
        ? { lunchOpen: !!active.lunchOpen, lunchHours: active.lunchHours ?? original.lunchHours! }
        : {}),
      groups: original.groups.map((g) => ({
        ...g,
        options: g.options.map((v) => ({
          ...v,
          blocked: !active.groups.some(
            (a) => a.id === g.id && a.options.some((o) => o.id === v.id && !o.blocked),
          ),
        })),
      })),
    }
  }
  const contactIds = new Set(
    (await db.selectFrom('contacts').select('order_id').execute()).map((r) => r.order_id),
  )
  const collections = new Map(
    (await db.selectFrom('pickups').selectAll().execute()).map(({ order_id, ...item }) => [
      order_id,
      { ...item, contact: contactIds.has(order_id) },
    ]),
  )
  const locked = await paidByPortion(db)
  const orders = rows.map((o): OrderView => {
    const lines = (byOrder.get(o.id) ?? []).map((p) => ({
      ...(JSON.parse(p.snapshot) as PriceSnapshot),
      id: p.id,
      ...(locked.has(p.id) ? { paid: locked.get(p.id)!.total } : {}),
      itemId: p.itemId,
      shared: !!p.sharedGroup && p.status !== 'cancelled',
      originTableId: p.originTableId,
      enteredBy: p.enteredBy,
      creditedTo: p.creditedTo,
      seatNo: p.seat_no,
      status: p.status,
      heldAt: p.held_at,
      canRestock: o.status === 'sent' && p.status === 'sent' && debited.has(p.id),
      offer:
        (p.status === 'unsent' || (p.status === 'sent' && o.status === 'sent')) && p.original_offer
          ? editable(p.original_offer)
          : null,
    }))
    const candidates = bills.get(o.id) ?? []
    // No legacy payment action when more than one bill exists.
    const check = candidates.length === 1 ? candidates[0] : undefined
    const payment = check && byCheck.get(check.id)
    const splitPaid = lines.reduce((n, p) => n + (p.paid ?? 0), 0)
    return {
      ...o,
      ...(splitPaid ? { splitPaid } : {}),
      collection: collections.get(o.id) ?? null,
      portions: lines,
      unsentCount: lines.filter((p) => p.status === 'unsent').length,
      total:
        lines.reduce((total, p) => (p.status === 'cancelled' ? total : total + p.total), 0) - splitPaid,
      check: check
        ? {
            id: check.id,
            due: check.due - splitPaid,
            status: check.status,
            version: check.version,
            allocations: (shares.get(check.id) ?? [])
              .flatMap((l) => residual(l, locked))
              .map((a) => ({
                portionId: a.portion_id,
                subtotal: a.subtotal,
                discount: a.discount,
                tax: a.tax,
                total: a.total,
              })),
          }
        : null,
      payment: payment
        ? {
            id: payment.id,
            ...(outside.has(payment.id) ? { external: outside.get(payment.id)! } : {}),
            tableId: payment.tableId,
            collectedBy: payment.collectedBy,
            allocations: (settlements.get(payment.id) ?? []).map((a) => ({
              checkId: a.check_id,
              amount: a.amount,
            })),
            method: payment.method,
            tendered: payment.tendered,
            paid: payment.paid,
            change: payment.change,
            at: payment.at,
          }
        : null,
    }
  })
  const policy = await db
    .selectFrom('dining_policy')
    .select(['mode', 'version'])
    .executeTakeFirstOrThrow()
  const active = await db
    .selectFrom('dining_sessions as d')
    .innerJoin('sessions as s', 's.id', 'd.session_id')
    .innerJoin(locations(db), 'a.session_id', 's.id')
    .select([
      's.id as sessionId',
      's.started',
      'a.table_id as tableId',
      'a.group_id as groupId',
      'a.source as sourceTableId',
      'a.previous_server as previousServer',
      'd.version',
      'd.guests',
      'd.present',
      'd.server',
      'd.settled_at as settledAt',
    ])
    .where('s.completed', 'is', null)
    .orderBy('a.position')
    .orderBy('a.table_id')
    .execute()
  const bySession = Map.groupBy(orders, (o) => o.sessionId)
  const sessions = active.map((row) => {
    const history = bySession.get(row.sessionId) ?? []
    const current = history.find((o) => o.status === 'draft' || o.status === 'sent')
    const payments = history.flatMap((o) => (o.payment ? [o.payment] : []))
    return {
      ...row,
      orderId: current?.id ?? null,
      orderVersion: current?.version ?? null,
      originalServer: history[0]?.originalServer ?? null,
      ticket: (current ?? history.find((o) => o.payment))?.id.slice(0, 8).toUpperCase() ?? '',
      paid:
        payments.reduce((n, p) => n + p.paid, 0) +
        history.reduce((sum, o) => sum + (o.splitPaid ?? 0), 0),
      lastPayment: payments[0] ?? null,
    }
  })
  return {
    ...(withEmployees ? { m7: await paymentState(db, open?.id ?? '') } : {}),
    ...(await splitState(db)),
    ...(await settlementState(db)),
    groups: await groupViews(db, sessions, orders),
    vacancies: await db
      .selectFrom('vacancies')
      .select(['id', 'table_id as tableId', 'at'])
      .where('cleared', 'is', null)
      .execute(),
    dining: { ...policy, sessions },
    service: await readService(db),
    ...(withEmployees ? { serviceStaff: await serviceStaff(db) } : {}),
    settings: await settingsHistory(db),
    capabilities: { quickOrders: true, pickup: true, contacts: contactsEnabled() },
    store: { ...store, approvalMode, country: 'US', currency: 'USD' },
    tables: await db.selectFrom('tables').selectAll().orderBy('id').execute(),
    stock: await db
      .selectFrom('stock_links as l')
      .innerJoin('stock_pools as p', 'p.id', 'l.pool_id')
      .select(['l.code', 'p.id as poolId', 'p.remaining'])
      .orderBy('l.code')
      .execute()
      .then((rows) => rows.filter((r) => menu.some((p) => p.code === r.code))),
    menu,
    catalog: cat,
    ...(open
      ? {
          closing: {
            revision: await closingRevision(db, open.id),
            pending: await pendingReceipts(db, open.id),
          },
        }
      : {}),
    days: days.map((d) => ({ ...d, report: d.report ? JSON.parse(d.report) : null })),
    orders,
    kitchenProgress: await progressBoard(db),
    tasks: (
      await db
        .selectFrom('tasks as t')
        .leftJoin('task_service as ts', 'ts.task_id', 't.id')
        .innerJoin('kitchen_batches as b', 'b.command_id', 't.command_id')
        .select([
          't.id',
          'ts.table_id as tableId',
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
        .leftJoin('ticket_service as ks', 'ks.command_id', 'k.command_id')
        .leftJoin(
          db
            .selectFrom('stock_returns')
            .select(['command_id', 'reason', 'approved_by', sql<number>`sum(quantity)`.as('quantity')])
            .groupBy('command_id')
            .as('r'),
          'r.command_id',
          'k.command_id',
        )
        .select([
          'k.command_id as commandId',
          'ks.table_id as tableId',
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
