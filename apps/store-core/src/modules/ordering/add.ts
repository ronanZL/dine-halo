import type { Command } from '@dinehalo/contracts'
import type { OrderId, OrderItemId, PortionId } from '@dinehalo/domain-primitives'
import { InvalidChoice, price, type Offer } from '@dinehalo/pricing'
import { newId, type Tx } from '../../platform/schema.ts'
import { Rejected, requireRule } from '../../platform/errors.ts'

export async function add(tx: Tx, orderId: OrderId, c: Extract<Command, { kind: 'add' }>) {
  const row = await tx.selectFrom('menu').select('offer').where('code', '=', c.code).executeTakeFirst()
  requireRule(row, 'MENU_CHANGED')
  const offer: Offer = JSON.parse(row.offer)
  requireRule(offer.revision === c.revision, 'MENU_CHANGED')
  const store = await tx.selectFrom('stores').select('tax_bps').executeTakeFirstOrThrow()
  try {
    const snapshot = price(offer, c.choices, store.tax_bps)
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
    await tx
      .insertInto('portions')
      .values({
        id: portionId,
        item_id: itemId,
        snapshot: JSON.stringify(snapshot),
        total: snapshot.total,
        tax: snapshot.tax,
      })
      .execute()
    return portionId
  } catch (error) {
    if (error instanceof InvalidChoice) throw new Rejected('INVALID_CHOICES')
    throw error
  }
}
