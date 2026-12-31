import { effectiveTip, openOp, readOps, totals } from '../billing/index.ts'
import { activeSettings } from '../settings/index.ts'
import { sql } from 'kysely'
import { catalog } from '../menu/index.ts'
import type { BusinessDayId } from '@dinehalo/domain-primitives'
import { businessDate, cents } from '@dinehalo/domain-primitives'
import { pendingReceipts } from './receipts.ts'
export { pendingReceipts, confirmCash } from './receipts.ts'
import { m10External, m10Fees } from '../m10/index.ts'
import { dayMetrics } from './report.ts'
import { clearTables, manageGroups } from '../dining/index.ts'
import type { Command, Report } from '@dinehalo/contracts'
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
// Only committed changes invalidate the preview. A failed attempt must remain retryable.
export async function closingRevision(tx: Tx, id: BusinessDayId) {
  const row = await tx
    .selectFrom('audit')
    .select((eb) => eb.fn.max('seq').as('revision'))
    .where('day_id', '=', id)
    .where('outcome', '=', 'success')
    .executeTakeFirstOrThrow()
  return row.revision ?? 0
}
export async function closeDay(
  tx: Tx,
  id: BusinessDayId,
  at: string,
  c: Extract<Command, { kind: 'closeDay' }>,
) {
  const { carry = [], clear, vacancies = [], revision } = c
  // Original clients can only close an already cleared batch.
  if (revision !== undefined || clear || vacancies.length)
    requireRule(revision === (await closingRevision(tx, id)), 'VERSION_CONFLICT')
  requireRule(!(await pendingReceipts(tx, id)).length, 'UNFINISHED')
  const ops = (await readOps(tx)).filter((o) => o.dayId === id)
  const applied = ops.filter((o) => o.status === 'succeeded')
  const charges = applied.filter((o) => o.action === 'charge')
  const active = charges.filter((o) => !applied.some((a) => a.action === 'void' && a.paymentId === o.id))
  requireRule(!ops.some(openOp) && active.every((o) => effectiveTip(ops, o) !== null), 'UNFINISHED')
  const cleared = clear
    ? (await clearTables(tx, id, { ...c, kind: 'clearTables', targets: clear }, at)).cleared
    : undefined
  const released = []
  for (const vacancyId of vacancies) {
    const result = await manageGroups(tx, id, { ...c, kind: 'clearVacancy', vacancyId }, at)
    released.push({ vacancyId, ...result.diningChange })
  }
  const unfinished = await tx
    .selectFrom('sessions')
    .select('id')
    .where('day_id', '=', id)
    .where('completed', 'is', null)
    .executeTakeFirst()
  const vacancy = await tx
    .selectFrom('vacancies as v')
    .innerJoin('dining_groups as g', 'g.id', 'v.group_id')
    .select('v.id')
    .where('g.day_id', '=', id)
    .where('v.cleared', 'is', null)
    .executeTakeFirst()
  requireRule(!unfinished && !vacancy, 'UNFINISHED')
  const orders = tx
    .selectFrom('sessions as s')
    .innerJoin('orders as o', 's.id', 'o.session_id')
    .where('s.day_id', '=', id)
  // Check both the legacy whole-check path and the per-bill cash ledger.
  // Each paid source uses exactly one path; reconcile all four frozen components.
  const mismatch = await sql`
    WITH batch AS (
      SELECT o.id,o.status FROM orders o JOIN sessions s ON s.id=o.session_id WHERE s.day_id=${id}
    )
    SELECT 1 FROM batch b LEFT JOIN checks c ON c.order_id=b.id
    LEFT JOIN payments p ON p.check_id=c.id
    LEFT JOIN payment_allocations pa ON pa.check_id=c.id
    WHERE (b.status='paid' AND (c.status IS NOT 'paid' OR
      CASE WHEN EXISTS(SELECT 1 FROM paid_lines WHERE order_id=b.id) THEN
        p.id IS NOT NULL OR pa.payment_id IS NOT NULL OR c.due != (SELECT sum(total) FROM paid_lines WHERE order_id=b.id)
      ELSE p.id IS NULL OR pa.payment_id IS NOT p.id OR pa.amount IS NOT c.due OR p.paid IS NOT c.due END
      OR (SELECT count(*) FROM checks WHERE order_id=b.id) != 1))
      OR (b.status!='paid' AND (b.status!='cancelled' OR c.status IS NOT NULL AND c.status!='cancelled'
          OR p.id IS NOT NULL OR pa.payment_id IS NOT NULL))
      OR c.due != (SELECT coalesce(sum(total),0) FROM check_allocations WHERE check_id=c.id)
    UNION ALL
    SELECT 1 FROM batch b JOIN items i ON i.order_id=b.id JOIN portions l ON l.item_id=i.id
    LEFT JOIN check_allocations a ON a.portion_id=l.id LEFT JOIN checks c ON c.id=a.check_id
    WHERE (l.status='sent' AND (c.order_id IS NOT b.id OR c.status IS NOT 'paid'
      OR a.total IS NOT l.total OR a.tax IS NOT l.tax
      OR a.total IS NOT json_extract(l.snapshot,'$.total')
      OR a.tax IS NOT json_extract(l.snapshot,'$.tax')
      OR a.subtotal IS NOT json_extract(l.snapshot,'$.subtotal')
      OR a.discount IS NOT coalesce(json_extract(l.snapshot,'$.discount'),0)))
      OR (l.status!='sent' AND a.check_id IS NOT NULL)
    UNION ALL
    SELECT 1 FROM settlements z WHERE z.day_id=${id} AND z.paid IS NOT
      (SELECT sum(l.total) FROM paid_bills b JOIN paid_lines l ON l.bill_id=b.bill_id WHERE b.settlement_id=z.id)
    UNION ALL
    SELECT 1 FROM paid_bills pb JOIN settlements z ON z.id=pb.settlement_id
      LEFT JOIN paid_lines l ON l.bill_id=pb.bill_id WHERE z.day_id=${id}
      GROUP BY pb.bill_id HAVING sum(l.total) IS NOT json_extract(pb.detail,'$.total')
        OR sum(l.subtotal) IS NOT json_extract(pb.detail,'$.subtotal')
        OR sum(l.discount) IS NOT json_extract(pb.detail,'$.discount')
        OR sum(l.tax) IS NOT json_extract(pb.detail,'$.tax')
        OR pb.bill_id IS NOT json_extract(pb.detail,'$.id')
        OR count(l.portion_id) IS NOT json_array_length(pb.detail,'$.lines')
    UNION ALL
    -- Equal line counts plus the unique (bill, portion) ledger key make this a one-to-one match.
    SELECT 1 FROM (
      SELECT l.bill_id,l.portion_id,l.order_id,l.table_id,l.origin,l.subtotal,l.discount,l.tax,l.total
      FROM paid_lines l JOIN paid_bills pb ON pb.bill_id=l.bill_id JOIN settlements z ON z.id=pb.settlement_id
      WHERE z.day_id=${id}
      EXCEPT
      SELECT pb.bill_id,j.value->>'portionId',j.value->>'orderId',j.value->>'tableId',j.value->>'origin',
        j.value->>'subtotal',j.value->>'discount',j.value->>'tax',j.value->>'total'
      FROM paid_bills pb JOIN settlements z ON z.id=pb.settlement_id JOIN json_each(pb.detail,'$.lines') j
      WHERE z.day_id=${id} AND j.type='object'
    )
    UNION ALL
    SELECT 1 FROM paid_lines l JOIN paid_bills pb ON pb.bill_id=l.bill_id JOIN settlements z ON z.id=pb.settlement_id
      JOIN orders o ON o.id=l.order_id JOIN sessions s ON s.id=o.session_id
      JOIN portions p ON p.id=l.portion_id JOIN items i ON i.id=p.item_id
      WHERE (z.day_id=${id} OR s.day_id=${id}) AND
        (s.day_id!=z.day_id OR o.status!='paid' OR i.order_id!=o.id OR p.status!='sent')
    UNION ALL
    SELECT 1 FROM batch b JOIN checks c ON c.order_id=b.id JOIN check_allocations a ON a.check_id=c.id
      LEFT JOIN paid_lines l ON l.portion_id=a.portion_id
      WHERE EXISTS(SELECT 1 FROM paid_lines WHERE order_id=b.id)
      GROUP BY a.portion_id HAVING sum(l.total) IS NOT a.total OR sum(l.subtotal) IS NOT a.subtotal
        OR sum(l.discount) IS NOT a.discount OR sum(l.tax) IS NOT a.tax
    LIMIT 1`.execute(tx)
  requireRule(!mismatch.rows.length, 'UNFINISHED')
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
      'p.id as paymentId',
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
  const receipts = await tx.selectFrom('settlements').selectAll().where('day_id', '=', id).execute()
  const paidOrders = await orders.where('o.status', '=', 'paid').select('o.id').execute()
  const sum = (key: 'tendered' | 'change' | 'paid' | 'due') =>
    cents(
      payments.reduce((n, p) => n + p[key], 0) +
        receipts.reduce((n, r) => n + r[key === 'due' ? 'paid' : key], 0),
    )
  const tax = cents(portions.reduce((n, p) => n + p.tax, 0))
  const due = cents(portions.reduce((n, p) => n + p.total, 0))
  const discount = portions.reduce(
    (n, p) => n + ((JSON.parse(p.snapshot) as { discount?: number }).discount ?? 0),
    0,
  )
  const byService = { table: 0, toGo: 0, eatIn: 0, pickup: 0 }
  for (const p of payments) byService[p.name ? 'pickup' : (p.mode ?? 'table')] += p.paid
  byService.table += receipts.reduce((n, r) => n + r.paid, 0)
  const metrics = await dayMetrics(tx, id)
  const tables = [
    ...(cleared ?? []).map((t) => t.tableId),
    ...released.map((t) => ('tableId' in t ? t.tableId : '')),
  ]
  if (tables.length)
    metrics.events.push({
      kind: 'clearTables',
      at,
      actor: c.actor ?? 'Demo Lin',
      terminal: c.terminal,
      detail: tables.join(' / '),
    })
  const report: Report = {
    metrics,
    ...(payments.some((p) => p.mode) ? { byService } : {}),
    ...(discount ? { discount, gross: due - tax + discount } : {}),
    orders: paidOrders.length,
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
  const outside = await m10External(tx, id)
  const fees = await m10Fees(tx, id)
  const external = outside.reduce((n, p) => n + p.external, 0)
  const outsideDue = outside.reduce((n, p) => n + p.principal, 0)
  if (outside.length || fees) report.sources = { external, fees, principal: outsideDue }
  if (ops.length || outside.length || fees) {
    const mirrors = new Set(charges.map((o) => o.settlementId))
    for (const p of outside) mirrors.add(p.paymentId)
    const ordinary = [
      ...payments.filter((p) => !mirrors.has(p.paymentId)),
      ...receipts.filter((r) => !mirrors.has(r.id)),
    ]
    const old = (key: 'paid' | 'change' | 'tendered') => ordinary.reduce((n, p) => n + p[key], 0)
    const m = totals(ops, id)
    const principal = active.reduce((n, o) => n + o.shares.reduce((s, v) => s + v.principal, 0), 0)
    requireRule(principal + old('paid') + outsideDue === due, 'UNFINISHED')
    m.cash += fees + old('paid')
    m.tendered += fees + old('tendered')
    m.change += old('change')
    m.net += fees + old('paid')
    requireRule(m.net === m.cash + m.card + m.tips - m.voids - m.refunds, 'UNFINISHED')
    const simulated = await tx
      .selectFrom('m7_config')
      .select('value')
      .where('key', '=', 'lab')
      .executeTakeFirst()
    if (simulated?.value === '1' || ops.some((o) => !o.legacy)) report.m7 = m
    report.tendered = m.tendered
    report.change = m.change
    report.net = m.net
    metrics.paymentIds = [
      ...outside.map((p) => p.paymentId),
      ...metrics.paymentIds.filter((p) => !mirrors.has(p)),
      ...charges.map((o) => (o.legacy ? o.settlementId! : o.id)),
    ]
    metrics.payments = metrics.paymentIds.length
  }
  await tx
    .updateTable('days')
    .set({ closed: at, report: JSON.stringify(report) })
    .where('id', '=', id)
    .execute()
  return { entityId: id, ...(cleared ? { cleared } : {}), diningChange: { revision, released } }
}
