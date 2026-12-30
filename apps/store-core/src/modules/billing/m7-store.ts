import type { Command, Receipt, Settlement, M7Op, M7State, M7Totals } from '@dinehalo/contracts'
import { sql } from 'kysely'
import type { Tx } from '../../platform/schema.ts'
import { requireRule } from '../../platform/errors.ts'
export const openOp = (op: M7Op) => op.status !== 'succeeded' && op.status !== 'notApplied'
export async function readOps(tx: Tx): Promise<M7Op[]> {
  // Pinned M4 upgrade fixtures run older migrations before opening the current Store Core.
  if (
    !(await sql`select 1 from sqlite_master where type='table' and name='m7_ops'`.execute(tx)).rows
      .length
  )
    return []
  return (
    await tx
      .selectFrom('m7_ops')
      .select('body')
      .orderBy(sql`rowid`)
      .execute()
  ).map((r) => JSON.parse(r.body) as M7Op)
}
export async function put(tx: Tx, op: M7Op) {
  const body = JSON.stringify(op)
  await tx
    .insertInto('m7_ops')
    .values({ id: op.id, body })
    .onConflict((oc) => oc.column('id').doUpdateSet({ body }))
    .execute()
}
export function balances(ops: M7Op[], billId: string) {
  let paid = 0,
    pending = 0
  for (const op of ops) {
    if (
      op.action !== 'charge' ||
      op.status === 'notApplied' ||
      ops.some((x) => x.paymentId === op.id && x.action === 'void' && x.status === 'succeeded')
    )
      continue
    const portion = op.shares.find((s) => s.billId === billId)?.principal ?? 0
    if (openOp(op)) pending += portion
    else paid += portion
  }
  return { paid, pending }
}
export function effectiveTip(ops: M7Op[], charge: M7Op) {
  return (
    ops.findLast((o) => o.paymentId === charge.id && o.action === 'tip' && o.status === 'succeeded')
      ?.tip ?? charge.tip
  )
}
export function totals(ops: M7Op[], dayId: string): M7Totals {
  const out = { cash: 0, card: 0, tips: 0, refunds: 0, voids: 0, net: 0, tendered: 0, change: 0 }
  for (const o of ops) {
    if (o.dayId !== dayId || o.status !== 'succeeded') continue
    out.net += o.amount
    if (o.action === 'charge') {
      out[o.method] += o.amount - (o.tip ?? 0)
      out.tendered += o.tendered
      out.change += o.change
      out.tips += o.tip ?? 0
    } else if (o.action === 'tip') out.tips += o.amount
    else if (o.action === 'refund') out.refunds -= o.amount
    else out.voids -= o.amount
  }
  requireRule(Object.values(out).every(Number.isSafeInteger), 'INVALID')
  return out
}
export async function paymentState(tx: Tx, dayId: string): Promise<M7State> {
  const ops = await readOps(tx)
  const config = new Map(
    (await tx.selectFrom('m7_config').selectAll().execute()).map((c) => [c.key, c.value]),
  )
  return {
    ops,
    simulation: config.get('lab') === '1',
    devices: Object.fromEntries([...config].filter(([k]) => k.startsWith('POS-'))),
    diningAfter: config.get('diningAfter') !== 'false',
    quickAfter: config.get('quickAfter') === 'true',
    totals: totals(ops, dayId),
  }
}

export async function recordCash(tx: Tx, c: Command, r: Receipt, at: string) {
  if ((c.kind !== 'cash' && c.kind !== 'payBills') || !r.paymentId) return
  const split = c.kind === 'payBills'
  const bills = split
    ? (
        await tx
          .selectFrom('paid_bills')
          .select('detail')
          .where('settlement_id', '=', r.paymentId)
          .execute()
      ).map((b) => JSON.parse(b.detail) as Settlement['bills'][number])
    : []
  const shares = split
    ? bills.map((b) => ({ billId: b.id, principal: b.total }))
    : [{ billId: c.checkId, principal: c.tendered - r.change! }]
  const orderIds = split
    ? [...new Set(bills.flatMap((b) => b.lines.map((l) => l.orderId)))]
    : [c.orderId]
  await put(tx, {
    id: c.commandId,
    paymentId: c.commandId,
    settlementId: r.paymentId,
    legacy: true,
    action: 'charge',
    status: 'succeeded',
    dayId: c.dayId,
    method: 'cash',
    actor: c.actor!,
    terminal: c.terminal,
    at,
    orderIds,
    deviceId: '',
    scenario: 'success',
    shares,
    planId: split ? c.planId : c.checkId,
    quote: split ? c.quote : String(c.version),
    amount: c.tendered - r.change!,
    change: r.change!,
    tip: 0,
    tendered: c.tendered,
  })
}
