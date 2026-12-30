import { canApprove } from '../staff/index.ts'
import { type Command } from '@dinehalo/contracts'
import type { PortionId } from '@dinehalo/domain-primitives'
import type { PriceSnapshot } from '@dinehalo/pricing'
import { Rejected, requireRule } from '../../platform/errors.ts'
import type { Tx } from '../../platform/schema.ts'

export async function debit(
  tx: Tx,
  commandId: string,
  lines: { id: PortionId; code: string; snapshot: string }[],
) {
  const links = await tx.selectFrom('stock_links').selectAll().execute()
  const pools = await tx.selectFrom('stock_pools').selectAll().execute()
  const demand = lines.flatMap((line) => {
    const s: PriceSnapshot = JSON.parse(line.snapshot)
    const mains = s.choices.filter((o) => o.pool)
    const units = mains.length
      ? mains
          .map((m, i) => ({ position: i + 1, id: m.pool }))
          .filter((m) => !s.keep?.includes(m.position))
      : Array.from({ length: s.units ?? 1 }, (_, position) => ({
          position,
          id: links.find((l) => l.code === line.code)?.pool_id,
        }))
    return units.flatMap(({ position, id }) => {
      const pool = pools.find((p) => p.id === id)
      requireRule(pool, 'STOCK_MISSING')
      return pool.mode === 'unlimited' ? [] : [{ pool, line, position }]
    })
  })
  for (const [id, group] of Map.groupBy(demand, (d) => d.pool.id)) {
    const { remaining } = group[0]!.pool
    if (remaining < group.length)
      throw new Rejected('STOCK_SHORTAGE', {
        codes: [...new Set(group.map((d) => d.line.code))],
        remaining,
        required: group.length,
      })
    await tx
      .updateTable('stock_pools')
      .set((eb) => ({ remaining: eb('remaining', '-', group.length), version: eb('version', '+', 1) }))
      .where('id', '=', id)
      .execute()
  }
  if (demand.length)
    await tx
      .insertInto('stock_debits')
      .values(
        demand.map(({ pool, line, position }) => ({
          portion_id: line.id,
          position,
          pool_id: pool.id,
          cycle: pool.cycle,
          command_id: commandId,
        })),
      )
      .execute()
}

export async function returnStock(
  tx: Tx,
  portionId: PortionId,
  commandId: string,
  actor: string | undefined,
  request: NonNullable<Extract<Command, { kind: 'cancelPortion' }>['restock']>,
) {
  requireRule(request.unprepared, 'NOT_UNPREPARED')
  requireRule(
    request.approvedBy && (await canApprove(tx, actor, request.approvedBy)),
    'RESTOCK_APPROVAL_REQUIRED',
  )
  const reason = request.reason?.trim()
  requireRule(reason, 'RESTOCK_REASON_REQUIRED')
  const debits = await tx
    .selectFrom('stock_debits')
    .selectAll()
    .where('portion_id', '=', portionId)
    .execute()
  requireRule(debits.length, 'NO_DEBIT')
  for (const d of debits) {
    await tx
      .insertInto('stock_returns')
      .values({
        portion_id: portionId,
        position: d.position,
        command_id: commandId,
        quantity: 1,
        reason,
        approved_by: request.approvedBy,
      })
      .execute()
    const change = await tx
      .updateTable('stock_pools')
      .set((eb) => ({ remaining: eb('remaining', '+', 1), version: eb('version', '+', 1) }))
      .where('id', '=', d.pool_id)
      .where('cycle', '=', d.cycle)
      .executeTakeFirst()
    requireRule(change.numUpdatedRows === 1n, 'NO_DEBIT')
  }
  return debits.length
}
