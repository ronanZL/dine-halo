import { configure } from './modules/settings/index.ts'
import { book, syncCollection, pickup } from './modules/pickup/index.ts'
import { manage } from './modules/menu/index.ts'
import type { Command, Receipt, ApprovalMode } from '@dinehalo/contracts'
import { activeDay, openDay, closeDay } from './modules/business-day/index.ts'
import { requireRule } from './platform/errors.ts'
import { counter, seat } from './modules/dining/index.ts'
import { createQuick, createOrder, updateOrder, type PortionChange } from './modules/ordering/index.ts'
import type { Tx } from './platform/schema.ts'
export async function dispatch(
  tx: Tx,
  c: Command,
  at: string,
  mode: ApprovalMode,
): Promise<Receipt & { portionChange?: PortionChange; orderTransition?: string }> {
  if (c.kind === 'settings') return configure(tx, c, at)
  if (c.kind === 'saveMenu' || c.kind === 'activate' || c.kind === 'adjust' || c.kind === 'override')
    return manage(tx, c, at)
  if (c.kind === 'openDay') return openDay(tx, at)
  if (c.kind === 'pickup') return pickup(tx, c, at)
  const day = await activeDay(tx)
  requireRule(day && day.id === c.dayId, 'DAY_CLOSED')
  if (c.kind === 'closeDay') return closeDay(tx, day.id, at, c.carry)
  if (c.kind === 'seat') return createOrder(tx, await seat(tx, day.id, c.tableId, at), at)
  if (c.kind === 'quick') {
    const session = await counter(tx, day.id, c.mode, at)
    const created = await createQuick(tx, session, c, at)
    await book(tx, created.entityId, day.id, c.mode, c.reservation, at)
    return created
  }
  const result = await updateOrder(tx, c, day.id, at, mode)
  await syncCollection(tx, c, at)
  return result
}
