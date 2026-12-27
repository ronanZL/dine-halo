import { demoManager, type Command } from '@dinehalo/contracts'
import type { PortionId } from '@dinehalo/domain-primitives'
import { Rejected, requireRule } from '../../platform/errors.ts'
import type { Tx } from '../../platform/schema.ts'

// One saleable unit per portion, including a shared main used in a combination.
export async function debit(tx: Tx, commandId: string, lines: { id: PortionId; code: string }[]) {
  const links = await tx
    .selectFrom('stock_links as l')
    .innerJoin('stock_pools as p', 'l.pool_id', 'p.id')
    .select(['l.code', 'p.id', 'p.remaining'])
    .where('l.code', 'in', [...new Set(lines.map((l) => l.code))])
    .execute()
  const byCode = new Map(links.map((l) => [l.code, l]))
  const demand = lines.map((line) => {
    const pool = byCode.get(line.code)
    requireRule(pool, 'STOCK_MISSING')
    return { line, pool }
  })
  const groups = Map.groupBy(demand, (d) => d.pool.id)
  for (const group of groups.values()) {
    const remaining = group[0]!.pool.remaining
    if (remaining < group.length)
      throw new Rejected('STOCK_SHORTAGE', {
        codes: [...new Set(group.map((d) => d.line.code))],
        remaining,
        required: group.length,
      })
  }
  for (const [id, group] of groups) {
    const result = await tx
      .updateTable('stock_pools')
      .set((eb) => ({ remaining: eb('remaining', '-', group.length) }))
      .where('id', '=', id)
      .where('remaining', '>=', group.length)
      .executeTakeFirst()
    requireRule(result.numUpdatedRows === 1n, 'STOCK_SHORTAGE')
  }
  await tx
    .insertInto('stock_debits')
    .values(
      demand.map(({ line, pool }) => ({
        portion_id: line.id,
        pool_id: pool.id,
        command_id: commandId,
      })),
    )
    .execute()
}

export async function returnStock(
  tx: Tx,
  portionId: PortionId,
  commandId: string,
  request: NonNullable<Extract<Command, { kind: 'cancelPortion' }>['restock']>,
) {
  requireRule(request.unprepared, 'NOT_UNPREPARED')
  requireRule(request.approvedBy === demoManager, 'RESTOCK_APPROVAL_REQUIRED')
  const reason = request.reason?.trim()
  requireRule(reason, 'RESTOCK_REASON_REQUIRED')
  const debit = await tx
    .selectFrom('stock_debits')
    .select('pool_id')
    .where('portion_id', '=', portionId)
    .executeTakeFirst()
  requireRule(debit, 'NO_DEBIT')
  await tx
    .insertInto('stock_returns')
    .values({
      portion_id: portionId,
      command_id: commandId,
      quantity: 1,
      reason,
      approved_by: request.approvedBy,
    })
    .execute()
  await tx
    .updateTable('stock_pools')
    .set((eb) => ({ remaining: eb('remaining', '+', 1) }))
    .where('id', '=', debit.pool_id)
    .execute()
}
