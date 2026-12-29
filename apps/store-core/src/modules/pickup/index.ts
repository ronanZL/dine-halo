import type { Command, QuickMode, Reservation } from '@dinehalo/contracts'
import {
  businessDate,
  resolveMinute,
  type OrderId,
  type BusinessDayId,
  type Version,
} from '@dinehalo/domain-primitives'
import type { Tx } from '../../platform/schema.ts'
import { readDraft, saveContact, endContact } from '../../platform/contacts.ts'
import { requireRule } from '../../platform/errors.ts'

export async function book(
  tx: Tx,
  orderId: OrderId,
  dayId: BusinessDayId,
  mode: QuickMode,
  details: Reservation | undefined,
  at: string,
) {
  const store = await tx.selectFrom('stores').select(['zone', 'cutoff']).executeTakeFirstOrThrow()
  const prior = await tx
    .selectFrom('pickups')
    .selectAll()
    .where('order_id', '=', orderId)
    .executeTakeFirst()
  const due = details ? resolveMinute(details.due, store.zone) : null
  if (details) {
    requireRule(
      mode === 'toGo' &&
        details.name.trim() &&
        details.name.replace(/\D/g, '').length <= 4 &&
        (!prior || details.source === prior.source),
      'BAD_RESERVATION',
    )
    const day = await tx
      .selectFrom('days')
      .select('date')
      .where('id', '=', dayId)
      .executeTakeFirstOrThrow()
    requireRule(
      due && due.getTime() > Date.parse(at) && businessDate(due, store.zone, store.cutoff) === day.date,
      'PICKUP_TIME',
    )
  }
  const phone = readDraft(details)
  const tail = phone?.slice(-4) ?? (details?.keepContact ? prior?.tail : null) ?? null
  requireRule(!details?.tail || details.tail === tail, 'CONTACT_INVALID')
  const fields = {
    name: details?.name.trim() ?? null,
    tail,
    due: due?.toISOString() ?? null,
    zone: store.zone,
  }
  if (prior) {
    requireRule(!prior.queued, 'INVALID_STATE')
    await tx.updateTable('pickups').set(fields).where('order_id', '=', orderId).execute()
  } else
    await tx
      .insertInto('pickups')
      .values({
        ...fields,
        order_id: orderId,
        source: details?.source ?? 'counter',
        queued: null,
        ready: null,
        collected: null,
        actor: null,
        terminal: null,
      })
      .execute()
  await saveContact(tx, orderId, details, phone)
}

// Called within the same transaction as the order mutation, before the receipt.
export async function syncCollection(tx: Tx, c: Extract<Command, { orderId: string }>, at: string) {
  const id = c.orderId as OrderId
  if (c.kind === 'cancelSent' || c.kind === 'cancelDraft') await endContact(tx, id, at)
  if (c.kind === 'changeMode') {
    await book(tx, id, c.dayId as BusinessDayId, c.mode, c.reservation, at)
    return
  }
  if (c.kind === 'cash' || c.kind === 'discount') return
  const row = await tx
    .selectFrom('pickups as p')
    .innerJoin('orders as o', 'o.id', 'p.order_id')
    .innerJoin('quick_sessions as q', 'q.session_id', 'o.session_id')
    .select(['p.queued', 'p.ready', 'o.status', 'q.mode'])
    .where('p.order_id', '=', id)
    .executeTakeFirst()
  if (!row || row.mode !== 'toGo') return
  const queued = row.status === 'sent' ? (row.queued ?? at) : null
  if (row.ready || row.queued !== queued)
    await tx.updateTable('pickups').set({ queued, ready: null }).where('order_id', '=', id).execute()
}

export async function pickup(tx: Tx, c: Extract<Command, { kind: 'pickup' }>, at: string) {
  const id = c.orderId as OrderId
  const row = await tx
    .selectFrom('pickups as p')
    .innerJoin('orders as o', 'o.id', 'p.order_id')
    .innerJoin('quick_sessions as q', 'o.session_id', 'q.session_id')
    .innerJoin('days as d', 'd.id', 'q.day_id')
    .leftJoin('checks as b', 'b.order_id', 'o.id')
    .leftJoin('payments as m', 'm.check_id', 'b.id')
    .select([
      'p.queued',
      'p.ready',
      'p.collected',
      'o.version',
      'o.status',
      'd.closed',
      'b.status as bill',
      'b.due',
      'm.paid',
    ])
    .where('q.mode', '=', 'toGo')
    .where('q.day_id', '=', c.dayId as BusinessDayId)
    .where('p.order_id', '=', id)
    .executeTakeFirst()
  requireRule(
    row && row.queued && !row.collected && (row.status === 'sent' || row.status === 'paid'),
    'PICKUP_BLOCKED',
  )
  requireRule(c.version === row.version, 'VERSION_CONFLICT')
  const paid = row.status === 'paid' && row.bill === 'paid' && row.paid !== null && row.paid === row.due
  requireRule(!row.closed || paid, 'PICKUP_BLOCKED')
  const portions = await tx
    .selectFrom('items as i')
    .innerJoin('portions as p', 'i.id', 'p.item_id')
    .select('p.status')
    .where('i.order_id', '=', id)
    .where('p.status', '!=', 'cancelled')
    .execute()
  requireRule(portions.length && portions.every((p) => p.status === 'sent'), 'UNSENT')
  requireRule(
    !(await tx
      .selectFrom('swaps')
      .select('original')
      .where('order_id', '=', id)
      .where('replacement', 'is', null)
      .executeTakeFirst()),
    'WHOLE_SET',
  )
  if (c.step === 'undo') requireRule(c.reason?.trim(), 'REASON_REQUIRED')
  requireRule(
    c.step === 'ready' ? !row.ready : row.ready && (c.step === 'undo' || paid),
    'PICKUP_BLOCKED',
  )
  const version = (row.version + 1) as Version
  const changed = await tx
    .updateTable('orders')
    .set({ version })
    .where('id', '=', id)
    .where('version', '=', row.version)
    .executeTakeFirst()
  requireRule(changed.numUpdatedRows === 1n, 'VERSION_CONFLICT')
  const result = await tx
    .updateTable('pickups')
    .set(
      c.step === 'collect'
        ? { collected: at, actor: c.actor ?? 'Demo Lin', terminal: c.terminal }
        : { ready: c.step === 'ready' ? at : null },
    )
    .where('order_id', '=', id)
    .where('collected', 'is', null)
    .executeTakeFirst()
  requireRule(result.numUpdatedRows === 1n, 'PICKUP_BLOCKED')
  if (c.step === 'collect') await endContact(tx, id, at)
  return { entityId: id, version, orderTransition: 'pickup ' + c.step }
}
