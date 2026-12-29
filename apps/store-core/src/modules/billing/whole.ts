import type { OrderId, CheckId } from '@dinehalo/domain-primitives'
import { frozenCheckTotals, type PriceSnapshot } from '@dinehalo/pricing'
import type { Tx } from '../../platform/schema.ts'
import { requireRule } from '../../platform/errors.ts'
// The current order commands own one whole check. Never infer a target by
// updating every check with the same originating order.
export async function singleCheck(tx: Tx, orderId: OrderId) {
  const rows = await tx
    .selectFrom('checks')
    .selectAll()
    .where('order_id', '=', orderId)
    .limit(2)
    .execute()
  requireRule(rows.length === 1 && rows[0]?.status === 'open', 'INVALID_STATE')
  return rows[0]
}

async function sentShares(tx: Tx, orderId: OrderId, due: number) {
  const portions = await tx
    .selectFrom('items as i')
    .innerJoin('portions as p', 'p.item_id', 'i.id')
    .select(['p.id', 'p.snapshot', 'p.tax', 'p.total'])
    .where('i.order_id', '=', orderId)
    .where('p.status', '=', 'sent')
    .orderBy('p.id')
    .execute()
  const shares = portions.map((p) => {
    const saved: PriceSnapshot = JSON.parse(p.snapshot)
    requireRule(saved.tax === p.tax && saved.total === p.total, 'INVALID_STATE')
    return {
      portion_id: p.id,
      subtotal: saved.subtotal,
      discount: saved.discount ?? 0,
      tax: p.tax,
      total: p.total,
    }
  })
  frozenCheckTotals(shares, due)
  return shares
}

// Reject split or foreign allocations even if their totals happen to agree.
export async function verifyWholeCheck(tx: Tx, orderId: OrderId) {
  const check = await singleCheck(tx, orderId)
  const expected = await sentShares(tx, orderId, check.due)
  const actual = await tx
    .selectFrom('check_allocations as a')
    .innerJoin('portions as p', 'p.id', 'a.portion_id')
    .innerJoin('items as i', 'i.id', 'p.item_id')
    .where((eb) => eb.or([eb('a.check_id', '=', check.id), eb('i.order_id', '=', orderId)]))
    .selectAll('a')
    .orderBy('a.portion_id')
    .execute()
  requireRule(
    expected.length === actual.length &&
      expected.every((e, i) => {
        const a = actual[i]!
        return (
          a.check_id === check.id &&
          e.portion_id === a.portion_id &&
          e.subtotal === a.subtotal &&
          e.discount === a.discount &&
          e.tax === a.tax &&
          e.total === a.total
        )
      }),
    'INVALID_STATE',
  )
}

export async function syncShares(tx: Tx, orderId: OrderId, checkId: CheckId, due: number) {
  const shares = await sentShares(tx, orderId, due)
  await tx.deleteFrom('check_allocations').where('check_id', '=', checkId).execute()
  if (shares.length)
    await tx
      .insertInto('check_allocations')
      .values(shares.map((s) => ({ check_id: checkId, ...s })))
      .execute()
}
