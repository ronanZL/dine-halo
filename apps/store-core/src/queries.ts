import { sql } from 'kysely'
import type { OrderView, State } from '@dinehalo/contracts'
import type { PriceSnapshot } from '@dinehalo/pricing'
import type { Tx } from './platform/schema.ts'

// A single consistent read model for the small demonstration dataset.
export async function snapshot(db: Tx): Promise<State> {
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
    .select(['p.id', 'p.item_id as itemId', 'p.snapshot', 'i.order_id as orderId'])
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
    }))
    const check = bills.get(o.id)
    const payment = check && byCheck.get(check.id)
    return {
      ...o,
      portions: lines,
      total: lines.reduce((total, p) => total + p.total, 0),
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
    store: { ...store, country: 'US', currency: 'USD' },
    tables: await db.selectFrom('tables').selectAll().orderBy('id').execute(),
    menu: (
      await db
        .selectFrom('menu')
        .select('offer')
        .orderBy(sql`rowid`)
        .execute()
    ).map((row) => JSON.parse(row.offer)),
    days: days.map((d) => ({ ...d, report: d.report ? JSON.parse(d.report) : null })),
    orders,
    tasks: await db
      .selectFrom('tasks')
      .select([
        'id',
        'order_id as orderId',
        'portion_id as portionId',
        'command_id as commandId',
        'created',
        'status',
      ])
      .execute(),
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
