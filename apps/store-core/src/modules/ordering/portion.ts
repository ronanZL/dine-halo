import { isDeepStrictEqual } from 'node:util'
import { adjustCheck } from '../billing/index.ts'
import { issueTicket } from '../kitchen/index.ts'
import { returnStock } from '../inventory/index.ts'
import { canApprove } from '../staff/index.ts'
import { type Command, type ApprovalMode } from '@dinehalo/contracts'
import type { OrderId, PortionId, TableId } from '@dinehalo/domain-primitives'
import { catalog, current } from '../menu/index.ts'
import { discounted, InvalidChoice, price, type Offer, type PriceSnapshot } from '@dinehalo/pricing'
import { Rejected, requireRule } from '../../platform/errors.ts'
import type { Tx } from '../../platform/schema.ts'

export function quote(offer: Offer, choices: string[], taxBps: number, paths?: PriceSnapshot['paths']) {
  try {
    const s = price(offer, choices, taxBps)
    if (paths) requireRule(isDeepStrictEqual(s.paths, paths), 'INVALID_CHOICES')
    return s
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
  tableId: TableId | null,
) {
  const row = await findPortion(tx, orderId, c.portionId)
  requireRule(row.status !== 'cancelled', 'INVALID_STATE')
  if (row.status === 'unsent' && c.kind === 'cancelPortion')
    requireRule(!c.restock && !c.swap && !c.kitchen, 'INVALID_STATE')
  const saved: PriceSnapshot = JSON.parse(row.snapshot)
  let updated = saved
  const settled =
    row.status === 'sent' && c.kind === 'editPortion'
      ? await tx.selectFrom('paid_lines').select('total').where('portion_id', '=', row.id).execute()
      : []
  const paid = settled.length > 0
  if (paid) {
    requireRule(
      settled.reduce((sum, r) => sum + r.total, 0) < saved.total &&
        c.kind === 'editPortion' &&
        c.seatNo === row.seat_no &&
        c.choices,
      'PAID_LOCK',
    )
    const task = await tx
      .selectFrom('tasks')
      .select('status')
      .where('portion_id', '=', row.id)
      .executeTakeFirst()
    requireRule(task?.status === 'pending', 'PAID_LOCK')
  }
  if (c.kind === 'editPortion') requireRule(!c.paths || c.choices, 'INVALID_CHOICES')
  if (c.kind === 'editPortion' && c.choices !== undefined) {
    requireRule(row.original_offer, 'ORIGINAL_MENU_MISSING')
    const offer: Offer = JSON.parse(row.original_offer)
    const next = quote(offer, c.choices, saved.taxBps, c.paths)
    if (paid) requireRule(next.subtotal === saved.subtotal, 'PAID_LOCK')
    if (saved.whole) requireRule(next.subtotal === saved.subtotal, 'DISCOUNT_LOCK')
    if (offer.family)
      for (const i of [0, 2]) {
        if (row.status === 'sent' || saved.keep?.includes(i / 2 + 1))
          requireRule(saved.choices[i]?.id === next.choices[i]?.id, 'WHOLE_SET')
        if (saved.keep?.includes(i / 2 + 1))
          requireRule(saved.choices[i + 1]?.id === next.choices[i + 1]?.id, 'WHOLE_SET')
      }
    const active = (await current(tx, at, await catalog(tx))).find((o) => o.code === saved.code)
    if (active?.basis)
      requireRule(
        next.choices.every(
          (o, i) =>
            saved.choices[i]?.id === o.id ||
            active.groups.some((g) => g.options.some((v) => v.id === o.id && !v.blocked)),
        ),
        'PAUSED',
      )
    try {
      // Preparation-only changes preserve every frozen component, including
      // the order-level share which cannot be recomputed as an item discount.
      updated =
        saved.whole || paid
          ? { ...saved, choices: next.choices, ...(next.paths ? { paths: next.paths } : {}) }
          : discounted({ ...saved, ...next }, saved.deal)
    } catch {
      throw new Rejected('DISCOUNT_LOCK')
    }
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
      requireRule(c.approvedBy && (await canApprove(tx, c.actor, c.approvedBy)), 'APPROVAL_REQUIRED')
    const replacement = returning ? 0 : updated.total
    const check = paid ? undefined : await adjustCheck(tx, orderId, saved.total, replacement)
    if (check) {
      portionChange.previousDue = check.due + saved.total - replacement
      portionChange.due = check.due
    }
    portionChange.taskId = await issueTicket(tx, row.id, tableId, {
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
      if (saved.choices.some((o) => o.pool)) {
        requireRule(
          c.kitchen && (!c.restock || c.kitchen.every((v) => v === 'unused')),
          'NOT_UNPREPARED',
        )
        requireRule(c.swap || !Array.from<string>(c.kitchen).includes('keep'), 'WHOLE_SET')
        if (c.swap) {
          const debits = await tx
            .selectFrom('stock_debits')
            .select('position')
            .where('portion_id', '=', row.id)
            .execute()
          requireRule(
            c.kitchen.every((v, i) => v !== 'keep' || debits.some((d) => d.position === i + 1)),
            'NO_DEBIT',
          )
          requireRule(c.approvedBy && (await canApprove(tx, c.actor, c.approvedBy)), 'APPROVAL_REQUIRED')
          await tx
            .insertInto('swaps')
            .values({
              order_id: orderId,
              original: row.id,
              replacement: null,
              feedback: JSON.stringify(c.kitchen),
            })
            .execute()
        }
      } else requireRule(!c.swap, 'WHOLE_SET')
      portionChange.returned = c.restock
        ? await returnStock(tx, row.id, c.commandId, c.actor, c.restock)
        : 0
    }
    return { portionId: row.id, ...(check ? { checkId: check.id } : {}), portionChange }
  }
  return { portionId: row.id, portionChange }
}
