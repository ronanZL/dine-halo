import { contactsEnabled } from './platform/contacts.ts'
import { settingsHistory } from './modules/settings/index.ts'
import { catalog, current } from './modules/menu/index.ts'
import { sql } from 'kysely'
import type { OrderView, State, ApprovalMode } from '@dinehalo/contracts'
import type { Offer, PriceSnapshot } from '@dinehalo/pricing'
import type { Tx } from './platform/schema.ts'

// A single consistent read model for the small demonstration dataset.
export async function snapshot(db: Tx, approvalMode: ApprovalMode): Promise<State> {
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
  const cat = await catalog(db)
  const menu = await current(db, new Date().toISOString(), cat)
  const debited = new Set(
    (await db.selectFrom('stock_debits').select('portion_id').execute()).map((d) => d.portion_id),
  )
  const portions = await db
    .selectFrom('portions as p')
    .innerJoin('items as i', 'i.id', 'p.item_id')

    .select([
      'p.id',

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
    .leftJoin('quick_sessions as q', 'q.session_id', 's.id')
    .leftJoin('assignments as a', 'a.session_id', 's.id')
    .select([
      'o.id',
      'o.status',
      'o.version',
      'o.created',
      's.day_id as dayId',
      's.id as sessionId',
      'a.table_id as tableId',
      'q.mode',
      'q.pickup',
    ])
    .orderBy(sql`o.rowid`, 'desc')
    .execute()
  const byOrder = Map.groupBy(portions, (p) => p.orderId)
  const byCheck = new Map(payments.map((p) => [p.check_id, p]))
  const bills = new Map(checks.map((c) => [c.order_id, c]))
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
  const orders = rows.map((o): OrderView => {
    const lines = (byOrder.get(o.id) ?? []).map((p) => ({
      ...(JSON.parse(p.snapshot) as PriceSnapshot),
      id: p.id,
      itemId: p.itemId,
      seatNo: p.seat_no,
      status: p.status,
      heldAt: p.held_at,
      canRestock: o.status === 'sent' && p.status === 'sent' && debited.has(p.id),
      offer:
        (p.status === 'unsent' || (p.status === 'sent' && o.status === 'sent')) && p.original_offer
          ? editable(p.original_offer)
          : null,
    }))
    const check = bills.get(o.id)
    const payment = check && byCheck.get(check.id)
    return {
      ...o,
      collection: collections.get(o.id) ?? null,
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
