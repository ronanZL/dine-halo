import { activeSettings } from '../settings/index.ts'
import { catalog } from '../menu/index.ts'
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
  const menu = (await activeSettings(tx))?.data ?? (await catalog(tx)).history.at(-1)
  if (menu) await tx.updateTable('stores').set({ zone: menu.zone, cutoff: menu.cutoff }).execute()
  const store = await tx.selectFrom('stores').selectAll().executeTakeFirstOrThrow()
  const id = newId<BusinessDayId>()
  const date = businessDate(new Date(at), store.zone, store.cutoff)
  if (!(await tx.selectFrom('days').select('id').where('date', '=', date).executeTakeFirst())) {
    for (const mode of ['daily', 'temporary'])
      await tx
        .updateTable('stock_pools')
        .set((eb) => ({
          cycle: eb('cycle', '+', 1),
          version: eb('version', '+', 1),
          remaining: eb.ref('quota'),
          mode: mode === 'daily' ? 'daily' : 'unlimited',
        }))
        .where('mode', '=', mode)
        .execute()
  }
  await tx.insertInto('days').values({ id, date, opened: at, closed: null, report: null }).execute()
  await tx
    .insertInto('day_context')
    .values({ day_id: id, zone: store.zone, cutoff: store.cutoff, estimated: 0 })
    .execute()
  return { entityId: id }
}
export async function closeDay(tx: Tx, id: BusinessDayId, at: string, carry: string[] = []) {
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
    .leftJoin('quick_sessions as q', 'q.session_id', 's.id')
    .leftJoin('pickups as u', 'u.order_id', 'o.id')
    .select([
      'o.id',
      'u.queued',
      'u.collected',
      'u.name',
      'q.mode',
      'p.tendered',
      'p.change',
      'p.paid',
      'c.due',
    ])
    .execute()
  const pending = payments.filter((p) => p.queued && !p.collected)
  requireRule(
    pending.length === carry.length && pending.every((p) => carry.includes(p.id)),
    'PICKUP_REVIEW',
  )
  const portions = await orders
    .innerJoin('items as i', 'i.order_id', 'o.id')
    .innerJoin('portions as p', 'p.item_id', 'i.id')
    .where('p.status', '=', 'sent')
    .select(['p.total', 'p.tax', 'p.snapshot'])
    .execute()
  const sum = (key: 'tendered' | 'change' | 'paid' | 'due') =>
    cents(payments.reduce((n, p) => n + p[key], 0))
  const tax = cents(portions.reduce((n, p) => n + p.tax, 0))
  const due = cents(portions.reduce((n, p) => n + p.total, 0))
  const discount = portions.reduce(
    (n, p) => n + ((JSON.parse(p.snapshot) as { discount?: number }).discount ?? 0),
    0,
  )
  const byService = { table: 0, toGo: 0, eatIn: 0, pickup: 0 }
  for (const p of payments) byService[p.name ? 'pickup' : (p.mode ?? 'table')] += p.paid
  const report: Report = {
    ...(payments.some((p) => p.mode) ? { byService } : {}),
    ...(discount ? { discount, gross: due - tax + discount } : {}),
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
