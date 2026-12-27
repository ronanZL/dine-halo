import type { Command, Receipt, ApprovalMode } from '@dinehalo/contracts'
import { activeDay, openDay, closeDay } from './modules/business-day/index.ts'
import { requireRule } from './platform/errors.ts'
import { seat } from './modules/dining/index.ts'
import { createOrder, updateOrder, type PortionChange } from './modules/ordering/index.ts'
import type { Tx } from './platform/schema.ts'
export async function dispatch(
  tx: Tx,
  c: Command,
  at: string,
  mode: ApprovalMode,
): Promise<Receipt & { portionChange?: PortionChange; orderTransition?: string }> {
  if (c.kind === 'openDay') return openDay(tx, at)
  const day = await activeDay(tx)
  requireRule(day && day.id === c.dayId, 'DAY_CLOSED')
  if (c.kind === 'closeDay') return closeDay(tx, day.id, at)
  if (c.kind === 'seat') return createOrder(tx, await seat(tx, day.id, c.tableId, at), at)
  return updateOrder(tx, c, day.id, at, mode)
}
