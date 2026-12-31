import { createHash } from 'node:crypto'
import type { BusinessDayId } from '@dinehalo/domain-primitives'
import type { Command, Receipt, Result, ApprovalMode } from '@dinehalo/contracts'
import { Rejected, requireRule } from './errors.ts'
import type { DB, Tx } from './schema.ts'
import { recordCash } from '../modules/billing/index.ts'
import { dispatch } from '../dispatch.ts'
import { beforeShift } from '../modules/m8/index.ts'
import { watchEarlierOrders } from '../modules/dining/index.ts'
import { syncKitchen, receiptJobs, guardPickup, confirmCarry } from '../modules/kitchen/index.ts'

function audit(c: Command, requestId: string, at: string) {
  return {
    command_id: c.commandId,
    request_id: requestId,
    at,
    actor: c.actor ?? 'Demo Lin',
    terminal: c.terminal,
    kind: c.kind,
    day_id: 'dayId' in c ? (c.dayId as BusinessDayId) : null,
  }
}
export function commandFingerprint(c: Command, authenticated: boolean) {
  // Keep M1 key order and array order. Include every nested field in future commands.
  return createHash('sha256')
    .update(
      JSON.stringify(c, (field, value: unknown) => {
        // Verified attestations are transaction evidence. A receipt lookup never resends them.
        if (authenticated && ['approvedBy', 'assistedBy', 'confirmedBy'].includes(field))
          return undefined
        if (!value || typeof value !== 'object' || Array.isArray(value)) return value
        return Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((k) => [k, (value as Record<string, unknown>)[k]]),
        )
      }),
    )
    .digest('hex')
}
export async function execute(
  db: DB,
  c: Command,
  requestId: string,
  mode: ApprovalMode,
  authorize?: (tx: Tx, command: Command) => Promise<unknown>,
  beforeWrite?: (tx: Tx) => Promise<void>,
): Promise<Result> {
  const fingerprint = commandFingerprint(c, !!authorize)
  const at = new Date().toISOString()
  const event = audit(c, requestId, at)
  const target =
    'sessionId' in c
      ? c.sessionId
      : 'orderId' in c
        ? c.orderId
        : 'tableId' in c
          ? c.tableId
          : (event.day_id ?? 'pine')
  const remember = (tx: Tx) =>
    tx
      .insertInto('commands')
      .values({ id: c.commandId, fingerprint, result: null })
      .onConflict((oc) => oc.column('id').doNothing())
      .execute()
  let authorized = !authorize
  try {
    const result = await db.transaction().execute(async (tx) => {
      await authorize?.(tx, c)
      authorized = true
      await remember(tx)
      const prev = await tx
        .selectFrom('commands')
        .selectAll()
        .where('id', '=', c.commandId)
        .executeTakeFirstOrThrow()
      requireRule(prev.fingerprint === fingerprint, 'COMMAND_MISMATCH')
      if (prev.result) return JSON.parse(prev.result) as Receipt
      await beforeWrite?.(tx)
      if (
        c.kind === 'paymentDevice' ||
        c.kind === 'paymentReview' ||
        c.kind === 'adjustPayment' ||
        (c.kind === 'takePayment' && c.method === 'card')
      )
        requireRule(authorize, 'FORBIDDEN')
      if (authorize) await beforeShift(tx, c, at)
      const refreshFloor = await watchEarlierOrders(tx, c)
      if (authorize && c.kind === 'pickup') await guardPickup(tx, c, Date.parse(at))
      const { diningChange, portionChange, orderTransition, ...receipt } = await dispatch(
        tx,
        c,
        at,
        mode,
      )
      if (authorize) await syncKitchen(tx, c, at)
      if (authorize && c.kind === 'closeDay') await confirmCarry(tx, c, Date.parse(at))
      if (authorize) await recordCash(tx, c, receipt, at)
      if (authorize) await receiptJobs(tx, c, receipt, Date.parse(at))
      await refreshFloor?.()
      const detail = JSON.stringify({
        target,
        ...(c.kind === 'closeDay' && c.carry ? { carry: c.carry } : {}),
        ...('scope' in c ? { scope: c.scope } : {}),
        ...(c.kind === 'discount' ||
        c.kind === 'cancelPortion' ||
        c.kind === 'override' ||
        c.kind === 'adjust'
          ? { request: c }
          : {}),
        transition:
          orderTransition ??
          (c.kind === 'openDay'
            ? 'closed -> open'
            : c.kind === 'closeDay'
              ? 'open -> closed'
              : 'free -> occupied'),
        ...((c.kind === 'cash' || c.kind === 'payBills') && (authorize || c.requireReceipt)
          ? { requireReceipt: true, paid: c.tendered - receipt.change! }
          : {}),
        ...(c.kind === 'takePayment' && c.method === 'cash' && authorize
          ? { requireReceipt: true, paid: c.tendered - receipt.change! }
          : {}),
        tendered: c.kind === 'cash' ? c.tendered : undefined,
        item: c.kind === 'add' || c.kind === 'quick' ? c.code : undefined,
        fromVersion: 'version' in c ? c.version : undefined,
        seatNo: c.kind === 'add' ? (c.seatNo ?? null) : undefined,
        ...(c.kind === 'add' && c.shared ? { shared: true } : {}),
        ...('assistedBy' in c && c.assistedBy ? { assistedBy: c.assistedBy } : {}),
        ...portionChange,
        ...diningChange,
        ...('reason' in c ? { reason: c.reason?.trim() } : {}),
        ...('approvedBy' in c ? { approvedBy: c.approvedBy } : {}),
        ...(c.kind === 'cancelPortion' ? { restock: c.restock } : {}),
        ...(c.kind === 'editPortion' || c.kind === 'cancelPortion' || c.kind === 'cancelSent'
          ? { approvalMode: mode }
          : {}),
        ...receipt,
      })
      await tx
        .insertInto('audit')
        .values({
          ...event,
          day_id: event.day_id ?? (c.kind === 'openDay' ? (receipt.entityId as BusinessDayId) : null),
          entity_id: receipt.entityId,
          detail,
          outcome: 'success',
        })
        .execute()
      await tx
        .updateTable('commands')
        .set({ result: JSON.stringify(receipt) })
        .where('id', '=', c.commandId)
        .execute()
      return receipt
    })
    return { ok: true, result }
  } catch (error) {
    const code = error instanceof Rejected ? error.code : 'INTERNAL'
    // The transaction above has ended. A failed attempt must survive its rollback.
    await db.transaction().execute(async (tx) => {
      if (authorized) await remember(tx)
      await tx
        .insertInto('audit')
        .values({ ...event, entity_id: target, detail: code, outcome: 'failure' })
        .execute()
    })
    return {
      ok: false,
      error: {
        code,
        requestId,
        ...(error instanceof Rejected && error.shortage ? { shortage: error.shortage } : {}),
        ...(error instanceof Rejected && error.kitchen ? { kitchen: error.kitchen } : {}),
      },
    }
  }
}
