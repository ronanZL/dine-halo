import { adjustCheck } from '../billing/index.ts'
import { issueTicket } from '../kitchen/index.ts'
import { returnStock } from '../inventory/index.ts'
import { demoManager, type Command, type ApprovalMode } from '@dinehalo/contracts'
import type { OrderId, PortionId } from '@dinehalo/domain-primitives'
import { InvalidChoice, price, type Offer, type PriceSnapshot } from '@dinehalo/pricing'
import { Rejected, requireRule } from '../../platform/errors.ts'
import type { Tx } from '../../platform/schema.ts'

export function quote(offer: Offer, choices: string[], taxBps: number) {
  try {
    return price(offer, choices, taxBps)
  } catch (error) {
    if (error instanceof InvalidChoice) throw new Rejected('INVALID_CHOICES')
    throw error
  }
}

export type PortionChange = {
  before: PriceSnapshot & { seatNo: number | null; status: 'unsent' | 'sent' }
  after: PriceSnapshot & { seatNo: number | null; status: 'unsent' | 'sent' | 'cancelled' }
  taskId?: string
  previousDue?: number
  due?: number
  returned?: number
}

export async function findPortion(tx: Tx, orderId: OrderId, portionId: string) {
  const row = await tx
    .selectFrom('portions as p')
    .innerJoin('items as i', 'p.item_id', 'i.id')
    .selectAll('p')
    .where('i.order_id', '=', orderId)
    .where('p.id', '=', portionId as PortionId)
    .executeTakeFirst()
  requireRule(row, 'NOT_FOUND')
  return row
}

export async function changePortion(
  tx: Tx,
  orderId: OrderId,
  c: Extract<Command, { kind: 'editPortion' | 'cancelPortion' }>,
  at: string,
  mode: ApprovalMode,
) {
  const row = await findPortion(tx, orderId, c.portionId)
  requireRule(row.status !== 'cancelled', 'INVALID_STATE')
  if (row.status === 'unsent' && c.kind === 'cancelPortion') requireRule(!c.restock, 'INVALID_STATE')
  const saved: PriceSnapshot = JSON.parse(row.snapshot)
  let updated = saved
  if (c.kind === 'editPortion' && c.choices !== undefined) {
    requireRule(row.original_offer, 'ORIGINAL_MENU_MISSING')
    updated = quote(JSON.parse(row.original_offer), c.choices, saved.taxBps)
  }
  const seatNo = c.kind === 'editPortion' ? c.seatNo : row.seat_no
  const status = c.kind === 'cancelPortion' ? 'cancelled' : row.status
  await tx
    .updateTable('portions')
    .set({
      seat_no: seatNo,
      status,
      held_at: status === 'cancelled' ? null : row.held_at,
      snapshot: JSON.stringify(updated),
      total: updated.total,
      tax: updated.tax,
    })
    .where('id', '=', row.id)
    .execute()
  const portionChange: PortionChange = {
    before: { ...saved, seatNo: row.seat_no, status: row.status },
    after: { ...updated, seatNo, status },
  }
  const changed = saved.choices.some((choice, i) => choice.id !== updated.choices[i]?.id)
  if (row.status === 'sent' && (changed || c.kind === 'cancelPortion')) {
    const reason = c.reason?.trim()
    requireRule(reason, 'REASON_REQUIRED')
    const returning = c.kind === 'cancelPortion'
    if (mode === 'strict' || (mode === 'tiered' && (returning || updated.total < saved.total)))
      requireRule(c.approvedBy === demoManager, 'APPROVAL_REQUIRED')
    const replacement = returning ? 0 : updated.total
    const check = await adjustCheck(tx, orderId, saved.total, replacement)
    portionChange.previousDue = check.due + saved.total - replacement
    portionChange.due = check.due
    portionChange.taskId = await issueTicket(tx, row.id, {
      command_id: c.commandId,
      kind: returning ? 'void' : 'change',
      created: at,
      reason,
      approved_by: c.approvedBy ?? null,
      seat_no: seatNo,
      original: row.snapshot,
      replacement: returning ? null : JSON.stringify(updated),
    })
    if (returning) {
      if (c.restock) await returnStock(tx, row.id, c.commandId, c.restock)
      portionChange.returned = c.restock ? 1 : 0
    }
    return { portionId: row.id, checkId: check.id, portionChange }
  }
  return { portionId: row.id, portionChange }
}
