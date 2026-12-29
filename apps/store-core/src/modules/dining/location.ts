import { sql } from 'kysely'
import type { DiningSessionId, TableId } from '@dinehalo/domain-primitives'
import type { Tx } from '../../platform/schema.ts'
import { requireRule } from '../../platform/errors.ts'

// A relocated member still owns its orders. Only the host has a live physical assignment.
export function locations(tx: Tx) {
  return tx
    .selectFrom('dining_sessions as loc')
    .leftJoin('assignments as own', (join) =>
      join.onRef('own.session_id', '=', 'loc.session_id').on('own.released', 'is', null),
    )
    .leftJoin('group_members as gm', (join) =>
      join.onRef('gm.session_id', '=', 'loc.session_id').on('gm.ended', 'is', null),
    )
    .select([
      'loc.session_id',
      'own.id as id',
      'gm.group_id',
      'gm.previous_server',
      'gm.position',
      sql<TableId>`coalesce(gm.location,own.table_id)`.as('table_id'),
      sql<TableId>`coalesce(gm.source,own.table_id)`.as('source'),
    ])
    .where((eb) => eb.or([eb('own.id', 'is not', null), eb('gm.group_id', 'is not', null)]))
    .as('a')
}

export async function requireGroups(tx: Tx, targets: readonly { sessionId: string }[]) {
  const ids = new Set(targets.map((t) => t.sessionId))
  const members = await tx
    .selectFrom('group_members')
    .select(['group_id', 'session_id'])
    .where('ended', 'is', null)
    .execute()
  const selected = new Set(members.filter((m) => ids.has(m.session_id)).map((m) => m.group_id))
  for (const m of members)
    if (selected.has(m.group_id)) requireRule(ids.has(m.session_id), 'GROUP_REQUIRED')
  return selected
}

export async function membersOf(tx: Tx, id: DiningSessionId) {
  const group = await tx
    .selectFrom('group_members')
    .select('group_id')
    .where('session_id', '=', id)
    .where('ended', 'is', null)
    .executeTakeFirst()
  if (!group) return
  const members = await tx
    .selectFrom('group_members')
    .select('session_id')
    .where('group_id', '=', group.group_id)
    .where('ended', 'is', null)
    .execute()
  return { id: group.group_id, ids: members.map((m) => m.session_id) }
}

export async function endGroup(tx: Tx, id: string, at: string) {
  await tx.updateTable('group_members').set({ ended: at }).where('group_id', '=', id).execute()
  await tx.updateTable('dining_groups').set({ ended: at }).where('id', '=', id).execute()
}
