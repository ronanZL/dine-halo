import { sql } from 'kysely'
import { rotateQuote } from '../billing/index.ts'
import { locations, requireGroups } from './location.ts'
import { canApprove, checkAssignment } from '../staff/index.ts'
import { type Command } from '@dinehalo/contracts'
import type { BusinessDayId, TableId, DiningSessionId, Version } from '@dinehalo/domain-primitives'
import { requireRule } from '../../platform/errors.ts'
import type { Tx } from '../../platform/schema.ts'

type Request<K extends Command['kind']> = Extract<Command, { kind: K }>

export function readService(tx: Tx) {
  return tx
    .selectFrom('service_policy')
    .select(['version', 'assistance', 'handoff', 'credit'])
    .where('id', '=', 1)
    .executeTakeFirstOrThrow()
}

export async function configureService(tx: Tx, c: Request<'servicePolicy'>) {
  const before = await readService(tx)
  requireRule(before.version === c.version, 'VERSION_CONFLICT')
  const after = {
    version: c.version + 1,
    assistance: c.assistance,
    handoff: c.handoff,
    credit: c.credit,
  }
  await tx.updateTable('service_policy').set(after).where('id', '=', 1).execute()
  return {
    entityId: 'pine',
    version: after.version,
    orderTransition: 'service policy',
    diningChange: { before, after },
  }
}

type Target = Request<'handoff'>['targets'][number]

// The floor exposes the latest active order's version. While an add-on is open,
// changes to the earlier order must invalidate the same floor preview.
export async function watchEarlierOrders(tx: Tx, c: Command) {
  const ids =
    'orderId' in c
      ? [c.orderId]
      : c.kind === 'saveSplit' || c.kind === 'resetSplit'
        ? c.targets.map((t) => t.orderId)
        : []
  if (!ids.length && !('planId' in c)) return
  const affected =
    'planId' in c ? sql`SELECT order_id FROM split_orders WHERE plan_id=${c.planId}` : sql.join(ids)
  const before = await sql<{ id: string; session_id: string; version: number; sessionVersion: number }>`
    SELECT o.id,o.session_id,o.version,d.version AS sessionVersion
    FROM orders o JOIN dining_sessions d ON d.session_id=o.session_id
    WHERE o.id IN (${affected}) AND o.status='sent'
      AND EXISTS (SELECT 1 FROM orders newer WHERE newer.session_id=o.session_id
        AND newer.rowid>o.rowid AND newer.status IN ('draft','sent'))
  `.execute(tx)
  return async () => {
    for (const row of before.rows) {
      await sql`UPDATE dining_sessions SET version=version+1
        WHERE session_id=${row.session_id} AND version=${row.sessionVersion}
        AND EXISTS (SELECT 1 FROM orders WHERE id=${row.id} AND version!=${row.version})`.execute(tx)
    }
  }
}

export async function review(tx: Tx, day: BusinessDayId, t: Target) {
  const row = await tx
    .selectFrom('dining_sessions as d')
    .innerJoin('sessions as s', 's.id', 'd.session_id')
    .innerJoin(locations(tx), 'a.session_id', 's.id')
    .leftJoin('orders as o', (join) =>
      join.onRef('o.session_id', '=', 's.id').on('o.status', 'in', ['draft', 'sent']),
    )
    .select([
      's.id as sessionId',
      'a.id as assignmentId',
      'a.group_id as groupId',
      'a.previous_server as previousServer',
      'a.source',
      'a.table_id as tableId',
      'd.version',
      'd.server',
      'o.id as orderId',
      'o.version as orderVersion',
    ])
    .where('s.day_id', '=', day)
    .where('s.completed', 'is', null)
    .where('s.id', '=', t.sessionId as DiningSessionId)
    .orderBy(sql`o.rowid`, 'desc')
    .executeTakeFirst()
  requireRule(
    row && row.version === t.version && row.orderVersion === t.orderVersion,
    'VERSION_CONFLICT',
  )
  return row
}

// Invalidate a pending send or edit from the previous location or owner.
export async function advance(tx: Tx, row: Awaited<ReturnType<typeof review>>, server = row.server) {
  await tx
    .updateTable('dining_sessions')
    .set({ version: row.version + 1, server })
    .where('session_id', '=', row.sessionId)
    .execute()
  await tx
    .updateTable('orders')
    .set((eb) => ({ version: eb('version', '+', 1 as Version) }))
    .where('session_id', '=', row.sessionId)
    .where('status', 'in', ['draft', 'sent'])
    .execute()
  const plans = await tx
    .selectFrom('split_orders as so')
    .innerJoin('orders as o', 'o.id', 'so.order_id')
    .innerJoin('split_plans as sp', (j) =>
      j.onRef('sp.id', '=', 'so.plan_id').onRef('sp.version', '=', 'so.version'),
    )
    .where('o.session_id', '=', row.sessionId)
    .where('o.status', '=', 'sent')
    .where(sql<boolean>`json_extract(sp.document, '$.confirmed') = 1`)
    .select('sp.id')
    .distinct()
    .execute()
  for (const plan of plans) await rotateQuote(tx, plan.id)
}

export async function vacantTable(tx: Tx, tableId: string) {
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
  const pending = await tx
    .selectFrom('vacancies')
    .select('id')
    .where('table_id', '=', table.id)
    .where('cleared', 'is', null)
    .executeTakeFirst()
  requireRule(!busy && !pending, 'OCCUPIED')
  return table
}

export async function moveTable(tx: Tx, day: BusinessDayId, c: Request<'moveTable'>, at: string) {
  const row = await review(tx, day, c)
  requireRule(!row.groupId && row.assignmentId !== null, 'GROUP_REQUIRED')
  requireRule(row.tableId !== c.tableId, 'INVALID')
  const table = await vacantTable(tx, c.tableId)
  await tx.updateTable('assignments').set({ released: at }).where('id', '=', row.assignmentId).execute()
  await tx
    .insertInto('assignments')
    .values({ table_id: table.id, session_id: row.sessionId, assigned: at, released: null })
    .execute()
  await advance(tx, row)
  return {
    entityId: row.sessionId,
    sessionId: row.sessionId,
    sessionVersion: row.version + 1,
    orderTransition: row.tableId + ' -> ' + table.id,
    diningChange: {
      fromTableId: row.tableId,
      toTableId: table.id,
      server: row.server,
      orderId: row.orderId,
    },
  }
}

export async function handoff(tx: Tx, day: BusinessDayId, c: Request<'handoff'>) {
  const policy = await readService(tx)
  requireRule(policy.version === c.policyVersion, 'VERSION_CONFLICT')
  if (policy.handoff === 'receiver') requireRule(c.confirmedBy === c.server, 'APPROVAL_REQUIRED')
  if (policy.handoff === 'manager')
    requireRule(c.approvedBy && (await canApprove(tx, c.actor, c.approvedBy)), 'APPROVAL_REQUIRED')
  const unique = new Map<string, Target>()
  for (const t of c.targets) {
    const prev = unique.get(t.sessionId)
    requireRule(
      !prev || (prev.version === t.version && prev.orderVersion === t.orderVersion),
      'VERSION_CONFLICT',
    )
    unique.set(t.sessionId, t)
  }
  await requireGroups(tx, c.targets)
  const changes = []
  for (const target of unique.values()) {
    const row = await review(tx, day, target)
    await checkAssignment(tx, c.actor, row.server, c.server)
    if (row.server === c.server) continue
    await advance(tx, row, c.server)
    changes.push({
      sessionId: row.sessionId,
      tableId: row.tableId,
      from: row.server,
      to: c.server,
      version: row.version + 1,
    })
  }
  requireRule(changes.length, 'INVALID')
  return {
    entityId: changes[0]!.sessionId,
    orderTransition: 'handoff',
    diningChange: {
      changes,
      server: c.server,
      policyVersion: c.policyVersion,
      mode: policy.handoff,
      confirmedBy: c.confirmedBy,
    },
  }
}

export async function checkAssistance(
  tx: Tx,
  c: Extract<Command, { orderId: string }>,
  server: string | null,
) {
  if (
    ![
      'add',
      'editPortion',
      'cancelPortion',
      'holdPortion',
      'resumePortion',
      'send',
      'firePortion',
      'endSwap',
      'resolveShared',
    ].includes(c.kind)
  )
    return
  if ((c.actor ?? 'Demo Lin') === server) return
  const { assistance } = await readService(tx)
  requireRule(assistance !== 'owner', 'FORBIDDEN')
  if (assistance === 'approval')
    requireRule(
      'assistedBy' in c && (await canApprove(tx, c.actor, c.assistedBy, server)),
      'APPROVAL_REQUIRED',
    )
  if (server && c.kind === 'cancelPortion')
    requireRule(c.approvedBy && (await canApprove(tx, c.actor, c.approvedBy)), 'APPROVAL_REQUIRED')
}
