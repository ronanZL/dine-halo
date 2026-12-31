import type { OrderId, Version } from '@dinehalo/domain-primitives'
import {
  settle,
  paymentCommand,
  guardPaymentEdit,
  hasPaymentLock,
  notePaid,
  changeLimit,
  finishPaid,
  reviewChange,
  invalidateOrder,
  editSplit,
  setSplitMode,
  syncSplit,
} from './modules/billing/index.ts'
import { configure } from './modules/settings/index.ts'
import { book, syncCollection, pickup } from './modules/pickup/index.ts'
import { manage } from './modules/menu/index.ts'
import type { Command, Receipt, ApprovalMode } from '@dinehalo/contracts'
import {
  activeDay,
  openDay,
  closeDay,
  confirmCash,
  pendingReceipts,
} from './modules/business-day/index.ts'
import { requireRule } from './platform/errors.ts'
import {
  moveTable,
  manageGroups,
  handoff,
  configureService,
  counter,
  seat,
  guests,
  clearTables,
  resume,
  clearMode,
} from './modules/dining/index.ts'
import { createQuick, createOrder, updateOrder, type PortionChange } from './modules/ordering/index.ts'
import type { Tx } from './platform/schema.ts'
import { guardSource } from './modules/m10/index.ts'
export async function dispatch(
  tx: Tx,
  c: Command,
  at: string,
  mode: ApprovalMode,
): Promise<
  Receipt & { diningChange?: object; portionChange?: PortionChange; orderTransition?: string }
> {
  await guardSource(tx, c)
  if (c.kind === 'changeLimit') return changeLimit(tx, c)
  if (c.kind === 'splitMode') return setSplitMode(tx, c)
  if (c.kind === 'servicePolicy') return configureService(tx, c)
  if (c.kind === 'clearMode') return clearMode(tx, c)
  if (c.kind === 'settings') return configure(tx, c, at)
  if (c.kind === 'saveMenu' || c.kind === 'activate' || c.kind === 'adjust' || c.kind === 'override')
    return manage(tx, c, at)
  if (c.kind === 'openDay') return openDay(tx, at)
  if (c.kind === 'pickup') return pickup(tx, c, at)
  const day = await activeDay(tx)
  requireRule(day && day.id === c.dayId, 'DAY_CLOSED')
  if (
    c.kind === 'mergeTables' ||
    c.kind === 'unmergeTables' ||
    c.kind === 'vacateTable' ||
    c.kind === 'clearVacancy'
  )
    return manageGroups(tx, day.id, c, at)
  if (
    c.kind === 'takePayment' ||
    c.kind === 'adjustPayment' ||
    c.kind === 'paymentDevice' ||
    c.kind === 'paymentReview'
  )
    return paymentCommand(tx, day.id, c, at)
  if (c.kind === 'saveSplit' || c.kind === 'resetSplit') return editSplit(tx, c)
  if (c.kind === 'payBills' || c.kind === 'assignPending') return settle(tx, day.id, c, at)
  if (c.kind === 'notePaid') return notePaid(tx, day.id, c, at)
  if (c.kind === 'addOn') {
    const id = c.orderId as OrderId
    const current = await tx
      .selectFrom('orders as o')
      .innerJoin('sessions as s', 's.id', 'o.session_id')
      .leftJoin('paid_lines as pl', 'pl.order_id', 'o.id')
      .where('s.day_id', '=', day.id)
      .where('o.id', '=', id)
      .where('o.status', '=', 'sent')
      .select(['o.session_id', 'pl.bill_id', 'o.version'])
      .executeTakeFirst()
    requireRule(current && current.version === c.version, 'VERSION_CONFLICT')
    requireRule(current.bill_id || (await hasPaymentLock(tx, id)), 'PAID_LOCK')
    const other = await tx
      .selectFrom('orders')
      .where('session_id', '=', current.session_id)
      .where('id', '!=', id)
      .where('status', 'in', ['draft', 'sent'])
      .select('id')
      .executeTakeFirst()
    requireRule(!other, 'INVALID_STATE')
    await tx
      .updateTable('orders')
      .set({ version: (c.version + 1) as Version })
      .where('id', '=', id)
      .execute()
    await invalidateOrder(tx, id)
    await tx
      .updateTable('dining_sessions')
      .set((eb) => ({ version: eb('version', '+', 1) }))
      .where('session_id', '=', current.session_id)
      .execute()
    return {
      ...(await createOrder(tx, current.session_id, at)),
      sessionId: current.session_id,
      orderTransition: 'paid portion -> add-on',
      diningChange: { previousOrderId: id },
    }
  }
  if (c.kind === 'moveTable') return moveTable(tx, day.id, c, at)
  if (c.kind === 'handoff') return handoff(tx, day.id, c)
  if (c.kind === 'closeDay') return closeDay(tx, day.id, at, c)
  if (c.kind === 'seat') {
    requireRule(c.guests, 'INVALID')
    const sessionId = await seat(tx, day.id, c.tableId, at, c.guests, c.actor ?? 'Demo Lin')
    return {
      ...(await createOrder(tx, sessionId, at)),
      sessionId,
      sessionVersion: 1,
      diningChange: { guests: c.guests },
    }
  }
  if (c.kind === 'guests') return guests(tx, day.id, c)
  if (c.kind === 'confirmCash') return confirmCash(tx, day.id, c.paymentId)
  if (c.kind === 'clearTables') {
    requireRule(
      !(
        await pendingReceipts(
          tx,
          day.id,
          c.targets.map((t) => t.sessionId),
        )
      ).length,
      'UNFINISHED',
    )
    return clearTables(tx, day.id, c, at)
  }
  if (c.kind === 'continueDining') {
    const sessionId = await resume(tx, day.id, c)
    return {
      ...(await createOrder(tx, sessionId, at)),
      sessionId,
      sessionVersion: c.version + 1,
      orderTransition: 'settled -> occupied',
    }
  }
  if (c.kind === 'quick') {
    const session = await counter(tx, day.id, c.mode, at)
    const created = await createQuick(tx, session, c, at)
    await book(tx, created.entityId, day.id, c.mode, c.reservation, at)
    return created
  }
  await guardPaymentEdit(tx, c)
  const result = await updateOrder(tx, c, day.id, at, mode)
  await syncCollection(tx, c, at)
  if (c.kind === 'cash' && 'change' in result && typeof result.change === 'number')
    await reviewChange(tx, result.change, c.reviewed, true)
  else if (c.kind !== 'cash') await invalidateOrder(tx, result.entityId)
  // The last blocker can be a held, unsent item. Cancelling it has no check
  // adjustment, but may complete an order whose remaining balance was returned.
  const completed = c.kind === 'cancelPortion' && (await finishPaid(tx, result.entityId, at))
  if (c.kind === 'discount' || 'checkId' in result || completed) {
    if (c.kind !== 'cash')
      await syncSplit(
        tx,
        result.entityId,
        c.commandId,
        c.kind === 'editPortion' || c.kind === 'cancelPortion' ? c.portionId : undefined,
      )
    const bill = await tx
      .selectFrom('checks')
      .select(['id', 'version'])
      .where('order_id', '=', result.entityId)
      .executeTakeFirstOrThrow()
    return {
      ...result,
      ...(completed ? { orderTransition: 'sent -> paid' } : {}),
      checkId: bill.id,
      checkVersion: bill.version,
    }
  }
  return result
}
