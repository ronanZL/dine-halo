import type { Command } from '@dinehalo/contracts'
import { activeSettings } from '../settings/index.ts'
import { inService, distribute, windowMatches, type Offer, type PriceSnapshot } from '@dinehalo/pricing'
import type { OrderId, PortionId } from '@dinehalo/domain-primitives'
import { requireRule, Rejected } from '../../platform/errors.ts'
import type { Tx } from '../../platform/schema.ts'
import { authorize, catalog, current } from '../menu/index.ts'
import { adjustCheck } from '../billing/index.ts'

export async function beforeChange(tx: Tx, orderId: OrderId, c: Extract<Command, { orderId: string }>) {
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
  if (c.kind !== 'discount') {
    if (c.kind === 'add' || c.kind === 'cancelPortion' || (c.kind === 'editPortion' && c.choices))
      requireRule(!whole, 'DISCOUNT_LOCK')
    return
  }
  authorize(c)
  const selected = lines.filter((l) => !c.portionId || c.portionId === l.id)
  requireRule(selected.length, 'EMPTY')
  requireRule(
    selected.every((l) => l.status === 'sent'),
    'UNSENT',
  )
  requireRule(c.portionId ? !whole : !lines.some((l) => l.line.deal && !l.line.whole), 'DISCOUNT_LOCK')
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
      authorize(c)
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
