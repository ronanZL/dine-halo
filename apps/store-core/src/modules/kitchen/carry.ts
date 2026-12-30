import { createHash } from 'node:crypto'
import { sql } from 'kysely'
import type { Command, KitchenCarry } from '@dinehalo/contracts'
import type { BusinessDayId } from '@dinehalo/domain-primitives'
import type { Tx } from '../../platform/schema.ts'
import { requireRule } from '../../platform/errors.ts'

// Unresolved rows remain visible across batches. A review never resolves an exception.
export async function carryPreview(tx: Tx, dayId: BusinessDayId): Promise<KitchenCarry | undefined> {
  const printing = await tx
    .selectFrom('kitchen_jobs')
    .select(['id', 'printer', 'kind', 'status', 'version'])
    .where('status', 'in', ['pending', 'sending', 'unsent', 'unknown', 'expired', 'stopped'])
    .where((eb) =>
      eb.or([
        eb('status', '!=', 'stopped'),
        eb('detail', '!=', 'superseded'),
        eb('first_failure', 'is not', null),
      ]),
    )
    .orderBy('id')
    .execute()
  const notices = await tx
    .selectFrom('kitchen_work')
    .select(['id', 'station', 'notice', 'ack', 'version', 'portion_id', 'component'])
    .where('notice', 'is not', null)
    .orderBy('id')
    .execute()
  const legacy = await tx
    .selectFrom('kitchen_legacy as l')
    .innerJoin('tasks as t', 't.id', 'l.task_id')
    .select(['l.task_id', 't.order_id', 't.portion_id'])
    .where('l.reviewed_at', 'is', null)
    .orderBy('l.task_id')
    .execute()
  if (!printing.length && !notices.length && !legacy.length) return
  const token = createHash('sha256')
    .update(JSON.stringify([dayId, printing, notices, legacy]))
    .digest('hex')
  return {
    token,
    printing: printing.map((p) => [p.status, p.printer, p.kind, p.id].join(' · ')),
    notices: notices.map((w) =>
      [w.ack ? 'acknowledged' : 'unacknowledged', w.station, w.notice, w.component, w.portion_id].join(
        ' · ',
      ),
    ),
    legacy: legacy.map((t) => [t.order_id, t.portion_id].join(' · ')),
  }
}

// Called after normal day closing, inside its existing transaction and authorization boundary.
export async function confirmCarry(tx: Tx, c: Command, at: number) {
  if (c.kind !== 'closeDay') return
  const day_id = c.dayId as BusinessDayId
  const preview = await carryPreview(tx, day_id)
  requireRule(c.kitchenReview === preview?.token, 'KITCHEN_PENDING')
  if (!preview) return
  requireRule(c.actor, 'FORBIDDEN')
  // A dispatch in progress may already have reached a device. Preserve that uncertainty.
  await sql`INSERT INTO kitchen_attempts(job_id,at,event,detail)
    SELECT id,${at},CASE status WHEN 'sending' THEN 'unknown' ELSE 'expired' END,'day closed'
    FROM kitchen_jobs WHERE status IN ('pending','unsent','sending')`.execute(tx)
  await sql`UPDATE kitchen_jobs SET status=CASE status WHEN 'sending' THEN 'unknown' ELSE 'expired' END,
    version=version+1,detail='day closed' WHERE status IN ('pending','unsent','sending')`.execute(tx)
  await tx
    .insertInto('kitchen_carry')
    .values({ day_id, at, actor: c.actor, body: JSON.stringify(preview) })
    .execute()
}
