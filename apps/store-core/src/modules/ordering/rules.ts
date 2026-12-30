import type { Command } from '@dinehalo/contracts'
import { activeSettings } from '../settings/index.ts'
import { inService, distribute, windowMatches, type Offer, type PriceSnapshot } from '@dinehalo/pricing'
import type { OrderId, PortionId } from '@dinehalo/domain-primitives'
import { requireRule, Rejected } from '../../platform/errors.ts'
import type { Tx } from '../../platform/schema.ts'
import { authorize, catalog, current } from '../menu/index.ts'
import { adjustCheck, splitState } from '../billing/index.ts'

export async function beforeChange(tx: Tx, orderId: OrderId, c: Extract<Command, { orderId: string }>) {
  if (c.kind !== 'add' && c.kind !== 'discount' && c.kind !== 'cancelPortion') return
  const rows = await tx
    .selectFrom('portions as p')
    .innerJoin('items as i', 'i.id', 'p.item_id')
    .select(['p.id', 'p.status', 'p.snapshot'])
    .where('i.order_id', '=', orderId)
    .where('p.status', '!=', 'cancelled')
    .orderBy('p.id')
    .execute()
  const lines = rows.map((r) => ({ ...r, line: JSON.parse(r.snapshot) as PriceSnapshot }))
  const whole = lines.some((r) => r.line.whole)
  if (c.kind === 'add') {
    requireRule(!whole, 'DISCOUNT_LOCK')
    return
  }
  const paid = new Set(
    (
      await tx.selectFrom('paid_lines').select('portion_id').where('order_id', '=', orderId).execute()
    ).map((r) => r.portion_id),
  )
  if (c.kind === 'cancelPortion') {
    requireRule(!paid.has(c.portionId as PortionId), 'PAID_LOCK')
    // Once paid, a return reverses only the recorded price and discount of this line.
    requireRule(!whole || (paid.size > 0 && !c.swap), 'DISCOUNT_LOCK')
    return
  }
  await authorize(tx, c)
  requireRule(!c.portionId || !c.billId, 'INVALID')
  let selected = lines.filter((l) => !c.portionId || c.portionId === l.id)
  if (c.billId) {
    const { splits } = await splitState(tx)
    const bill = splits.find((s) => s.orderIds.includes(orderId))?.bills.find((b) => b.id === c.billId)
    requireRule(bill, 'INVALID_SPLIT')
    const included = new Set(bill.portionIds)
    const shares = new Map(bill.pieces?.map((p) => [p.portionId, p.total]))
    selected = lines.filter(
      (l) => !paid.has(l.id) && (included.has(l.id) || shares.get(l.id) === l.line.total),
    )
  } else if (c.portionId) {
    requireRule(!paid.has(c.portionId as PortionId), 'PAID_LOCK')
  } else requireRule(!paid.size, 'PAID_LOCK')
  requireRule(selected.length, 'EMPTY')
  requireRule(
    selected.every((l) => l.status === 'sent'),
    'UNSENT',
  )
  requireRule(
    c.portionId || c.billId ? !whole : !lines.some((l) => l.line.deal && !l.line.whole),
    'DISCOUNT_LOCK',
  )
  const deal = c.mode === 'remove' ? undefined : { mode: c.mode, value: c.value }
  requireRule(
    deal ? !selected.some((l) => l.line.deal) : selected.some((l) => l.line.deal),
    'DISCOUNT_LOCK',
  )

  let updated: PriceSnapshot[]
  try {
    updated = distribute(
      selected.map((r) => r.line),
      deal,
      !c.portionId,
    )
    // Preserve the bill's exact reduction, without marking the whole order as discounted.
    if (c.billId && deal) {
      for (const line of updated) {
        delete line.whole
        if (line.discount) line.deal = { mode: 'fixed', value: line.discount }
        else {
          delete line.deal
          delete line.discount
        }
      }
    }
  } catch {
    throw new Rejected('INVALID')
  }
  for (const [i, line] of updated.entries())
    await tx
      .updateTable('portions')
      .set({ snapshot: JSON.stringify(line), total: line.total, tax: line.tax })
      .where('id', '=', selected[i]!.id)
      .execute()
  await adjustCheck(
    tx,
    orderId,
    selected.reduce((n, r) => n + r.line.total, 0),
    updated.reduce((n, l) => n + l.total, 0),
  )
}

export async function checkBatch(
  tx: Tx,
  c: Extract<Command, { kind: 'send' | 'firePortion' }>,
  lines: { id: PortionId; snapshot: string; original_offer: string | null }[],
  at: string,
) {
  const cat = await catalog(tx)
  const setting = await activeSettings(tx)
  if (setting) {
    const store = await tx.selectFrom('stores').select('zone').executeTakeFirstOrThrow()
    requireRule(inService(setting.data, store.zone, at), 'CLOSED_WINDOW')
  }
  if (!cat.history.length) return
  const offers = await current(tx, at, cat)
  for (const row of lines) {
    const s: PriceSnapshot = JSON.parse(row.snapshot)
    const original: Offer | null = row.original_offer ? JSON.parse(row.original_offer) : null
    const o = offers.find((o) => o.code === s.code)
    requireRule(o, 'MENU_CHANGED')
    if (original?.lunchOnly && !o.lunchOpen) {
      requireRule(
        c.scope === JSON.stringify([c.dayId, c.orderId, c.version, lines.map((l) => l.id)]) &&
          c.approvedBy &&
          c.reason?.trim(),
        'LATE',
      )
      await authorize(tx, c)
    }
    requireRule(
      s.choices.every(
        (v, i) =>
          s.keep?.includes(Math.floor(i / 2) + 1) ||
          o.groups.some((g) => g.id === v.group && g.options.some((a) => a.id === v.id)),
      ),
      'MENU_CHANGED',
    )
    const config = cat.history.at(-1)!
    requireRule(setting || windowMatches(config.hours, at, o.zone!), 'CLOSED_WINDOW')
    requireRule(o.blocked !== '非营业时间' && o.blocked !== '未上架', 'CLOSED_WINDOW')
    const paused = cat.overrides.filter(
      (v) => v.amount === null && v.channel !== 'web' && (!v.until || v.until > at),
    )
    const targets = [
      s.code,
      'pool:' + o.pool,
      ...s.choices
        .filter((_, i) => !s.keep?.includes(Math.floor(i / 2) + 1))
        .flatMap((v) => ['option:' + v.id, 'option:' + v.ref, s.code + ':' + v.id, 'pool:' + v.pool]),
    ]
    requireRule(!paused.some((v) => targets.includes(v.target)), 'PAUSED')
  }
}
