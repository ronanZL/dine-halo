import { createHash } from 'node:crypto'
import type { BusinessDayId } from '@dinehalo/domain-primitives'
import type { Command, Receipt, Result } from '@dinehalo/contracts'
import { Rejected, requireRule } from './errors.ts'
import type { DB, Tx } from './schema.ts'
import { dispatch } from '../dispatch.ts'

function audit(c: Command, requestId: string, at: string) {
  return {
    command_id: c.commandId,
    request_id: requestId,
    at,
    actor: 'Demo Lin',
    terminal: c.terminal,
    kind: c.kind,
    day_id: 'dayId' in c ? (c.dayId as BusinessDayId) : null,
  }
}
export async function execute(db: DB, c: Command, requestId: string): Promise<Result> {
  // Wire input is flat except for choices, whose order is part of the request.
  const fingerprint = createHash('sha256')
    .update(JSON.stringify(c, Object.keys(c).sort()))
    .digest('hex')
  const at = new Date().toISOString()
  const event = audit(c, requestId, at)
  const target = 'orderId' in c ? c.orderId : 'tableId' in c ? c.tableId : (event.day_id ?? 'pine')
  const remember = (tx: Tx) =>
    tx
      .insertInto('commands')
      .values({ id: c.commandId, fingerprint, result: null })
      .onConflict((oc) => oc.column('id').doNothing())
      .execute()
  try {
    const result = await db.transaction().execute(async (tx) => {
      await remember(tx)
      const prev = await tx
        .selectFrom('commands')
        .selectAll()
        .where('id', '=', c.commandId)
        .executeTakeFirstOrThrow()
      requireRule(prev.fingerprint === fingerprint, 'COMMAND_MISMATCH')
      if (prev.result) return JSON.parse(prev.result) as Receipt
      const receipt = await dispatch(tx, c, at)
      const detail = JSON.stringify({
        target,
        transition: {
          openDay: 'closed -> open',
          closeDay: 'open -> closed',
          seat: 'free -> occupied',
          add: 'draft -> draft',
          send: 'draft -> sent',
          cash: 'sent -> paid, occupied -> free',
          cancelEmpty: 'draft -> cancelled, occupied -> free',
        }[c.kind],
        tendered: c.kind === 'cash' ? c.tendered : undefined,
        item: c.kind === 'add' ? c.code : undefined,
        fromVersion: 'version' in c ? c.version : undefined,
        ...receipt,
      })
      await tx
        .insertInto('audit')
        .values({
          ...event,
          day_id: event.day_id ?? (receipt.entityId as BusinessDayId),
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
      await remember(tx)
      await tx
        .insertInto('audit')
        .values({ ...event, entity_id: target, detail: code, outcome: 'failure' })
        .execute()
    })
    return { ok: false, error: { code, requestId } }
  }
}
