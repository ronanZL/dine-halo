import type { BusinessDayId } from '@dinehalo/domain-primitives'
import { businessDate, cents } from '@dinehalo/domain-primitives'
import type { Report } from '@dinehalo/contracts'
import { requireRule } from '../../platform/errors.ts'
import { newId, type Tx } from '../../platform/schema.ts'
export async function activeDay(tx: Tx) {
  return tx.selectFrom('days').select('id').where('closed', 'is', null).executeTakeFirst()
}
export async function openDay(tx: Tx, at: string) {
  requireRule(!(await activeDay(tx)), 'DAY_OPEN')
  const store = await tx.selectFrom('stores').selectAll().executeTakeFirstOrThrow()
  const id = newId<BusinessDayId>()
  const date = businessDate(new Date(at), store.zone, store.cutoff)
  await tx.insertInto('days').values({ id, date, opened: at, closed: null, report: null }).execute()
  return { entityId: id }
}
export async function closeDay(tx: Tx, id: BusinessDayId, at: string) {
  const unfinished = await tx
    .selectFrom('sessions')
    .select('id')
    .where('day_id', '=', id)
    .where('completed', 'is', null)
    .executeTakeFirst()
  requireRule(!unfinished, 'UNFINISHED')
  const orders = tx
    .selectFrom('sessions as s')
    .innerJoin('orders as o', 's.id', 'o.session_id')
    .where('s.day_id', '=', id)
  const payments = await orders
    .innerJoin('checks as c', 'c.order_id', 'o.id')
    .innerJoin('payments as p', 'p.check_id', 'c.id')
    .select(['p.tendered', 'p.change', 'p.paid', 'c.due'])
    .execute()
  const portions = await orders
    .innerJoin('items as i', 'i.order_id', 'o.id')
    .innerJoin('portions as p', 'p.item_id', 'i.id')
    .where('p.status', '=', 'sent')
    .select(['p.total', 'p.tax'])
    .execute()
  const sum = (key: keyof (typeof payments)[number]) => cents(payments.reduce((n, p) => n + p[key], 0))
  const tax = cents(portions.reduce((n, p) => n + p.tax, 0))
  const due = cents(portions.reduce((n, p) => n + p.total, 0))
  const report: Report = {
    orders: payments.length,
    subtotal: due - tax,
    tax,
    due,
    tendered: sum('tendered'),
    change: sum('change'),
    net: sum('paid'),
  }
  requireRule(
    due === sum('due') && due === report.net && report.net === report.tendered - report.change,
    'UNFINISHED',
  )
  await tx
    .updateTable('days')
    .set({ closed: at, report: JSON.stringify(report) })
    .where('id', '=', id)
    .execute()
  return { entityId: id }
}
