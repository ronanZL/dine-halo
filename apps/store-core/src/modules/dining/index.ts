import type { BusinessDayId, DiningSessionId, TableId } from '@dinehalo/domain-primitives'
import { newId, type Tx } from '../../platform/schema.ts'
import { requireRule } from '../../platform/errors.ts'
export async function seat(tx: Tx, dayId: BusinessDayId, tableId: string, at: string) {
  const table = await tx
    .selectFrom('tables')
    .select('id')
    .where('id', '=', tableId as TableId)
    .executeTakeFirst()
  requireRule(table, 'NOT_FOUND')
  const busy = await tx
    .selectFrom('assignments')
    .select('table_id')
    .where('table_id', '=', table.id)
    .where('released', 'is', null)
    .executeTakeFirst()
  requireRule(!busy, 'OCCUPIED')
  const id = newId<DiningSessionId>()
  await tx.insertInto('sessions').values({ id, day_id: dayId, started: at, completed: null }).execute()
  await tx
    .insertInto('assignments')
    .values({ session_id: id, table_id: table.id, released: null })
    .execute()
  return id
}
export async function finish(tx: Tx, sessionId: DiningSessionId, at: string) {
  await tx
    .updateTable('sessions')
    .set({ completed: at })
    .where('id', '=', sessionId)
    .where('completed', 'is', null)
    .returning('id')
    .executeTakeFirstOrThrow()
  await tx
    .updateTable('assignments')
    .set({ released: at })
    .where('session_id', '=', sessionId)
    .where('released', 'is', null)
    .returning('table_id')
    .executeTakeFirstOrThrow()
}
