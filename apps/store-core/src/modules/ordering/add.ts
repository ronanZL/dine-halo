import type { Command } from '@dinehalo/contracts'
import type { OrderId, OrderItemId, PortionId } from '@dinehalo/domain-primitives'
import { catalog, current } from '../menu/index.ts'
import { findPortion } from './portion.ts'
import type { PriceSnapshot } from '@dinehalo/pricing'
import { newId, type Tx } from '../../platform/schema.ts'
import { quote } from './portion.ts'
import { requireRule } from '../../platform/errors.ts'

export async function add(tx: Tx, orderId: OrderId, c: Extract<Command, { kind: 'add' }>, at: string) {
  const cat = await catalog(tx)
  const offer = (await current(tx, at, cat)).find((o) => o.code === c.code)
  requireRule(offer && offer.revision === c.revision && offer.basis === c.basis, 'MENU_CHANGED')
  requireRule(
    !offer.blocked || !!c.replaces,
    offer?.blocked?.includes('营业') || offer?.blocked?.includes('午市') ? 'CLOSED_WINDOW' : 'PAUSED',
  )
  const store = await tx.selectFrom('stores').select('tax_bps').executeTakeFirstOrThrow()
  const snapshot = quote(offer, c.choices, offer.tax ?? store.tax_bps, c.paths)
  if (offer.basis)
    Object.assign(snapshot, { added: at, basis: offer.basis, source: offer.source, note: c.note })
  const item = await tx
    .selectFrom('items')
    .select('id')
    .where('order_id', '=', orderId)
    .where('code', '=', c.code)
    .executeTakeFirst()
  const itemId = item?.id ?? newId<OrderItemId>()
  if (!item)
    await tx.insertInto('items').values({ id: itemId, order_id: orderId, code: c.code }).execute()
  const portionId = newId<PortionId>()
  if (c.replaces) {
    requireRule(
      offer.family &&
        (!offer.blocked || offer.blocked.startsWith('主菜') || offer.blocked.startsWith('缺少可选主菜')),
      'WHOLE_SET',
    )
    const old = await findPortion(tx, orderId, c.replaces)
    const swap = await tx
      .selectFrom('swaps')
      .selectAll()
      .where('original', '=', old.id)
      .where('replacement', 'is', null)
      .executeTakeFirst()
    const prior: PriceSnapshot = JSON.parse(old.snapshot)
    requireRule(swap && prior.code === offer.code, 'WHOLE_SET')
    const feedback: string[] = JSON.parse(swap.feedback)
    const evidence = await tx
      .selectFrom('stock_debits')
      .selectAll()
      .where('portion_id', '=', old.id)
      .execute()
    snapshot.keep = []
    for (const [i, value] of feedback.entries())
      if (value === 'keep') {
        requireRule(
          evidence.some((d) => d.position === i + 1) &&
            [2 * i, 2 * i + 1].every((j) => prior.choices[j]?.id === snapshot.choices[j]?.id),
          'WHOLE_SET',
        )
        snapshot.keep.push(i + 1)
      }
    snapshot.replaces = old.id
    await tx
      .updateTable('swaps')
      .set({ replacement: portionId })
      .where('original', '=', old.id)
      .execute()
  }
  requireRule(
    snapshot.choices.every((o, i) => !o.blocked || snapshot.keep?.includes(Math.floor(i / 2) + 1)),
    'PAUSED',
  )
  if (offer.family) {
    const demand = snapshot.choices.filter(
      (o, i) => o.pool && !snapshot.keep?.includes(Math.floor(i / 2) + 1),
    )
    for (const [pool, units] of Map.groupBy(demand, (o) => o.pool)) {
      const p = cat.pools.find((p) => p.id === pool)
      requireRule(p && (p.mode === 'unlimited' || p.remaining >= units.length), 'STOCK_SHORTAGE')
    }
  }
  await tx
    .insertInto('portions')
    .values({
      id: portionId,
      item_id: itemId,
      original_offer: JSON.stringify(offer),
      status: 'unsent',
      seat_no: c.seatNo ?? null,
      snapshot: JSON.stringify(snapshot),
      total: snapshot.total,
      tax: snapshot.tax,
    })
    .execute()
  return portionId
}
